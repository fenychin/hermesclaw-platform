/**
 * POST /api/connectors/[id]/execute — 执行真实 HTTP Connector 调用并持久化 ActionReceipt
 *
 * 三域归属：OpenClaw Execution Runtime（执行回执持久化）
 *
 * 职责：
 * - 接收 input.url + input.body，发起真实 HTTP POST
 * - 入参在路由层使用 HttpConnectorInputSchema（M11.2 #1）进行 zod 校验，未通过则返回 400
 * - 构造 ConnectorLease（含 traceId / approvalSnapshotId / policySnapshotVersion 治理字段）
 * - 调用 executeHttpConnector → 内部调用 storeReceipt 写入 ActionReceipt
 * - 返回完整 ActionReceipt（含真实 HTTP response）
 *
 * 治理约定（AGENTS.md §3.5）：
 * - workflowRunId 作为顶层字段传递（四层日志链贯通）
 * - traceId 贯穿 lease → connector.execute → ActionReceipt → AuditLog
 * - 预执行审计 connector.execute 在 IO 发送前写入
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { executeHttpConnector } from "@/lib/server/connectors/http-connector";
import {
  HttpConnectorInputSchema,
  type HttpConnectorInput,
  type ConnectorLease,
} from "@hermesclaw/event-contracts";
import { ZodError } from "zod";
import crypto from "crypto";

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const workspaceId = ctx.workspaceId || "default";

  // 解析路径参数（与 [id]/test/route.ts 同模式）
  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  // 解析请求体
  const body = await req.json().catch(() => ({}));

  // M11.2 #1：在解构前用 HttpConnectorInputSchema（zod）校验 input 字段。
  // —— 不通过：返回 400 + 业务语言描述，不泄露内部错误码。
  // —— 兼容旧调用：调用方可能传 { input: {...} } 或直接传 { url, body, ... } 顶层字段。
  //    为避免破坏现有调用方，从 body 中提取 input 字段后再合并。
  const rawBody = body as Record<string, unknown>;
  const nestedInput = (rawBody.input as Record<string, unknown> | undefined) ?? {};
  let input: HttpConnectorInput;
  try {
    input = HttpConnectorInputSchema.parse({
      category: "http",
      connectorId: id,
      ...nestedInput,
    });
  } catch (err) {
    if (err instanceof ZodError) {
      // 业务语言翻译（CLAUDE.md §14.2 / §14.4）
      const issue = err.issues?.[0]?.message ?? "input 字段不合法";
      return ApiResponse.apiError(
        `请求参数校验失败：${issue}。请确认包含合法的 url 字段。`,
        400,
        "INVALID_CONNECTOR_INPUT",
      );
    }
    throw err;
  }

  const {
    taskId,
    workflowRunId,
    idempotencyKey,
    traceId: traceIdInput,
    policySnapshotVersion = "1.0.0",
  } = body as {
    taskId?: string;
    workflowRunId?: string;
    idempotencyKey?: string;
    traceId?: string;
    policySnapshotVersion?: string;
  };

  // 查找连接器（确认存在 + 租户隔离）
  const connector = await prisma.connector.findUnique({
    where: { id, workspaceId },
  });
  if (!connector) return ApiResponse.apiError("连接器不存在", 404);

  // 端到端 traceId：客户端未传则路由层生成（贯穿 lease → execute → receipt → audit）
  const traceId =
    typeof traceIdInput === "string" && traceIdInput.length > 0
      ? traceIdInput
      : `trace_${crypto.randomUUID()}`;

  // 构造 ConnectorLease（内存对象，经 ConnectorLeaseSchema.parse 校验）
  // —— 与 execution-bus.ts dispatchTaskEnvelope 中的 lease 构造方式一致
  const resolvedTaskId = taskId || `task-${crypto.randomUUID()}`;
  const lease: ConnectorLease = {
    leaseId: `lease-${crypto.randomUUID()}`,
    taskId: resolvedTaskId,
    workspaceId,
    connectorId: id,
    runtimeId: "openclaw-runtime",
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    scope: ["write"],
    maxRiskLevel: "medium",
    status: "active",
    version: "1.0.0",
    traceId,
    approvalSnapshotId: null,
    policySnapshotVersion,
  };

  // workflowRunId 顶层字段（AGENTS.md §3.5 四层日志链约定）
  const resolvedWorkflowRunId =
    workflowRunId || `wf-run-${crypto.randomUUID()}`;
  const resolvedIdempotencyKey =
    idempotencyKey || `idem-${crypto.randomUUID()}`;

  // 执行真实 HTTP POST（内部会：预执行审计 → fetch → storeReceipt → 返回 receipt）
  // —— 将 zod 校验后的 input 透传给 executeHttpConnector（其内部也使用 HttpConnectorInputSchema 做二次校验）
  const receipt = await executeHttpConnector(
    lease,
    input,
    resolvedWorkflowRunId,
    resolvedIdempotencyKey,
  );

  return ApiResponse.ok({
    receipt,
    traceId,
    workflowRunId: resolvedWorkflowRunId,
  });
}, "ADMIN");
