/**
 * POST /api/connectors/[id]/execute — 执行真实 HTTP Connector 调用并持久化 ActionReceipt
 *
 * 三域归属：OpenClaw Execution Runtime（执行回执持久化）
 *
 * 职责：
 * - 接收 input.url + input.body，发起真实 HTTP POST
 * - 构造 ConnectorLease（含 traceId / approvalSnapshotId / policySnapshotVersion 治理字段）
 * - 调用 executeHttpConnector → 内部调用 storeReceipt 写入 ActionReceipt 表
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
import type { ConnectorLease } from "@hermesclaw/event-contracts";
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
  const {
    input,
    taskId,
    workflowRunId,
    idempotencyKey,
    traceId: traceIdInput,
    policySnapshotVersion = "1.0.0",
  } = body as {
    input?: Record<string, unknown>;
    taskId?: string;
    workflowRunId?: string;
    idempotencyKey?: string;
    traceId?: string;
    policySnapshotVersion?: string;
  };

  // 校验 input.url（executeHttpConnector 强制要求）
  if (!input || typeof input.url !== "string" || input.url.length === 0) {
    return ApiResponse.apiError(
      "input.url 必填（HTTP Connector 需要目标 URL）",
      400,
    );
  }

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
