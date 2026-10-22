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
 * - workflowRunId 作为顶层字段传递（四层日志链贯通）— P0-5 修复：必填，拒绝伪造
 * - traceId 贯穿 lease → connector.execute → ActionReceipt → AuditLog
 * - 预执行审计 connector.execute 在 IO 发送前写入
 * - P0-5 修复：添加 checkAutomationGate 审批门禁
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { executeHttpConnector } from "@/lib/server/connectors/http-connector";
import { runIntegrationCall } from "@/lib/server/integrations/resilience";
import { checkAutomationGate } from "@/lib/server/guardrail";
import {
  HttpConnectorInputSchema,
  type HttpConnectorInput,
  type ConnectorLease,
} from "@orrix/agent-os/event-contracts";
import { ZodError } from "zod";
import crypto from "crypto";

export const POST = withRBAC(async (req: Request, ctx) => {
  const workspaceId = ctx.workspaceId;

  // 解析路径参数（与 [id]/test/route.ts 同模式）
  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  // 解析请求体
  const body = await req.json().catch(() => ({}));

  // M11.2 #1：在解构前用 HttpConnectorInputSchema（zod）校验 input 字段。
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
    confirm,
  } = body as {
    taskId?: string;
    workflowRunId?: string;
    idempotencyKey?: string;
    traceId?: string;
    policySnapshotVersion?: string;
    confirm?: boolean;
  };

  // P0-5 修复：workflowRunId 必填，拒绝伪造的假 ID
  if (!workflowRunId || typeof workflowRunId !== "string" || workflowRunId.length === 0) {
    return ApiResponse.apiError(
      "缺少必填字段 workflowRunId。请通过 TaskEnvelope → WorkflowRun 链路传入真实的 workflowRunId。",
      400,
      "WORKFLOW_RUN_ID_REQUIRED",
    );
  }

  // P0-5 修复：审批门禁 — 所有 HTTP 连接器写操作必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: "L2",
    riskLevel: "medium",
    confirmed: confirm === true,
    actionName: `HTTP 连接器执行: ${input.url}`,
  });
  if (!gate.ok) return gate.response;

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

  // 构造 ConnectorLease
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

  // P0-5 修复：使用真实 workflowRunId（非伪造），确保四层日志链贯通
  const resolvedIdempotencyKey =
    idempotencyKey || `idem-${crypto.randomUUID()}`;

  // 执行真实 HTTP POST（内部会：预执行审计 → fetch → storeReceipt → 返回 receipt）
  // 第三方 Connector 执行统一韧性：超时 + 熔断；HTTP 写操作不自动重试（幂等由调用方保证）
  const receipt = await runIntegrationCall(
    "connector.http.execute",
    () => executeHttpConnector(
    lease,
    input,
    workflowRunId,
    resolvedIdempotencyKey,
  ),
    {
      key: `connector:${id}`,
      timeoutMs: 30_000,
      retries: 0,
      failureThreshold: 5,
      cooldownMs: 30_000,
    },
  );

  return ApiResponse.ok({
    receipt,
    traceId,
    workflowRunId,
  });
}, "ADMIN");
