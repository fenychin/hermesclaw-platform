import crypto from "crypto"
import { isIP } from "node:net"
import {
  ActionReceiptSchema,
  type ActionReceipt,
} from "@hermesclaw/event-contracts"
import {
  ConnectorLeaseSchema,
  HttpConnectorInputSchema,
  type ConnectorLease,
  type HttpConnectorInput,
} from "@hermesclaw/event-contracts"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { actorFromSession } from "@/lib/server/audit"
import type { AuditRiskLevel } from "@/types"
import { storeReceipt } from "../receipt-store"
import { ZodError } from "zod"
import { logger } from "@/lib/logger"

// ─── SSRF 防护：内网 IP 黑名单 ──────────────────────────────────────────
const SSRF_BLOCKED_CIDRS = [
  { prefix: "127.", label: "loopback" },
  { prefix: "10.", label: "private-class-a" },
  { prefix: "0.", label: "zero-network" },
  { prefix: "169.254.", label: "link-local" },
  { prefix: "100.64.", label: "cgnat" },
]

const SSRF_BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "169.254.169.254",
])

function isPrivateIPv4(hostname: string): boolean {
  if (SSRF_BLOCKED_HOSTNAMES.has(hostname.toLowerCase())) return true
  if (isIP(hostname) !== 4) return false
  for (const cidr of SSRF_BLOCKED_CIDRS) {
    if (hostname.startsWith(cidr.prefix)) return true
  }
  // 172.16.0.0/12
  const ip = isIP(hostname)
  if (ip === 4) {
    const parts = hostname.split(".").map(Number)
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
    if (parts[0] === 192 && parts[1] === 168) return true
  }
  return false
}

function validateUrlForSSRF(rawUrl: string): void {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error("[http-connector] SSRF blocked: invalid URL format")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`[http-connector] SSRF blocked: unsupported protocol "${parsed.protocol}"`)
  }
  if (isPrivateIPv4(parsed.hostname)) {
    throw new Error(`[http-connector] SSRF blocked: target is internal/private IP (${parsed.hostname})`)
  }
}

/**
 * 执行真实的 HTTP POST 交互，并返回 ActionReceipt。
 *
 * 遵守 AGENTS.md §3.4 契约与 §6 治理要求：
 * - 验证租约合法性（ConnectorLeaseSchema.parse）
 * - 入参 zod 校验（HttpConnectorInputSchema — M11.2 #1）
 * - 对外写操作必须产生回执 (ActionReceipt)
 * - 声明明确的补偿策略 (compensationStrategy)
 * - 操作执行前记录 AuditLog (action: 'connector.execute')
 */
export async function executeHttpConnector(
  lease: ConnectorLease,
  input: HttpConnectorInput | Record<string, unknown>,
  workflowRunId: string,
  idempotencyKey: string
): Promise<ActionReceipt> {
  // 1. 强校验 ConnectorLease 契约
  ConnectorLeaseSchema.parse(lease);

  // 1.1 入参 zod 校验（M11.2 #1 — 最小集：仅 http-connector 强制 schema 校验）
  // —— 已通过路由层 HttpConnectorInputSchema 校验的入参，此处为二次校验（防御性）；
  // —— 若调用方未走路由（如 execution-bus.ts），由此处兜底校验。
  // —— 兼容：若 input 不是 HttpConnectorInput 形状（无 category 字段），直接降级为旧 Record 路径。
  let resolvedInput: HttpConnectorInput;
  if (
    typeof input === "object" &&
    input !== null &&
    (input as { category?: unknown }).category === "http"
  ) {
    try {
      resolvedInput = HttpConnectorInputSchema.parse(input);
    } catch (err) {
      if (err instanceof ZodError) {
        const issue = err.issues?.[0]?.message ?? "input 字段不合法";
        throw new Error(`[http-connector] 入参校验失败：${issue}`);
      }
      throw err;
    }
  } else {
    // 向后兼容：保留旧 Record<string, unknown> 路径（如 execution-bus.ts 直接调用）
    // —— 这里仅做 url 必填校验，不强制其他 schema 字段
    const fallbackUrl =
      typeof input === "object" && input !== null
        ? (input as { url?: unknown }).url
        : undefined;
    if (typeof fallbackUrl !== "string" || fallbackUrl.length === 0) {
      throw new Error(
        "[http-connector] input.url is required. " +
          "For IM/messaging channels, use executeOpenClawGateway() instead of executeHttpConnector()."
      );
    }
    resolvedInput = {
      category: "http",
      connectorId:
        (typeof input === "object" && input !== null
          ? (input as { connectorId?: unknown }).connectorId
          : undefined) as string,
      url: fallbackUrl,
      body:
        (typeof input === "object" && input !== null
          ? ((input as { body?: unknown }).body as Record<string, unknown>)
          : undefined) || {},
    };
  }

  // 2. 提取输入参数
  // TD-SPRINT-C-001: 移除 httpbin 兜底；IM/消息类通道请改用 executeOpenClawGateway()
  const url = resolvedInput.url;
  const body = (resolvedInput.body as Record<string, unknown>) || {};

  // 1.5 高危租约校验（AGENTS.md §3.5 高危租约校验约定）
  if (lease.leaseId.startsWith('acp-')) {
    const { prisma } = await import("@/lib/prisma");
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId: lease.leaseId }
    });
    if (!checkpoint || checkpoint.decision !== 'approved') {
      throw new Error(`[http-connector] ConnectorLease token is invalid or expired: ${lease.leaseId}`);
    }
    if (checkpoint.expiresAt.getTime() < Date.now()) {
      throw new Error(`[http-connector] ConnectorLease token is invalid or expired: ${lease.leaseId}`);
    }
    if (checkpoint.workspaceId !== lease.workspaceId) {
      throw new Error(`[http-connector] ConnectorLease does not match workspace: ${lease.leaseId}`);
    }
    // 写入对账审计日志（M11.1：透传 traceId 以建立"审批-租约-物理执行"可追溯链条）
    await writeAuditLog({
      actor: lease.runtimeId || 'system',
      action: 'approval.verified',
      targetType: 'approval',
      targetId: lease.leaseId,
      detail: `Verified and consumed approval checkpoint token ${lease.leaseId} for HTTP Connector POST execution.`,
      riskLevel: 'low',
      workspaceId: lease.workspaceId,
      workflowRunId: workflowRunId,
      traceId: lease.traceId ?? undefined,
    });
  }

  // 3. 预执行审计（AGENTS.md §3.5 连接器预执行审计约定）
  const actor = await actorFromSession();
  const auditRiskLevel: AuditRiskLevel =
    lease.maxRiskLevel === "critical" ? "high" : (lease.maxRiskLevel as AuditRiskLevel);

  const connectorAudit = await createAuditEntry({
    actor,
    action: "connector.execute",
    targetType: "connector",
    targetId: lease.connectorId,
    detail: `HTTP Connector executing POST request to URL: ${url}`,
    riskLevel: auditRiskLevel,
    workspaceId: lease.workspaceId,
    workflowRunId,
    // M11.1 发现#3：透传 traceId 以建立"lease→connector.execute→AuditLog"可追溯链
    traceId: lease.traceId ?? undefined,
  });

  // 3.5 SSRF 防护：校验目标 URL 非内网地址
  validateUrlForSSRF(url);

  // 4. 执行真实 HTTP POST 交互
  let outcome: "success" | "failure" = "success";
  let responseData: Record<string, unknown> = {};
  let errorCode: string | undefined = undefined;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      outcome = "failure";
      errorCode = `HTTP_ERR_${res.status}`;
      responseData = {
        status: res.status,
        statusText: res.statusText,
        message: "Target HTTP server returned a non-ok status code",
      };
    } else {
      const text = await res.text();
      try {
        responseData = JSON.parse(text);
      } catch {
        responseData = { text };
      }
    }
  } catch (err) {
    outcome = "failure";
    errorCode = "NETWORK_ERROR";
    responseData = {
      error: err instanceof Error ? err.message : String(err),
      message: "Failed to connect to the target host",
    };
  }

  // 4.5 更新预执行审计状态（AGENTS.md §3.5 连接器预执行审计约定）
  await updateAuditEntry({
    auditId: connectorAudit.auditId,
    status: outcome === "success" ? "success" : "failed",
    detail: outcome === "success"
      ? `HTTP POST to ${url} completed successfully`
      : `HTTP POST to ${url} failed: ${errorCode}`
  });

  // 5. 组装 ActionReceipt
  const receipt: ActionReceipt = {
    receiptId: `rcpt-${crypto.randomUUID()}`,
    taskId: lease.taskId,
    workflowRunId,
    connectorId: lease.connectorId,
    idempotencyKey,
    outcome,
    executedAt: new Date().toISOString(),
    response: responseData,
    errorCode,
    // 不可逆写操作必须声明 compensationStrategy (AGENTS §3.4)
    compensationStrategy: "This action performed an HTTP POST. Compensation: Send a reversing DELETE request or perform manual verification via target transaction logs.",
    version: "1.0.0",
  };

  // 5.5 存入数据库 (P0 四层日志链贯通；M11.1：透传 traceId 以贯通"lease→receipt"链)
  try {
    await storeReceipt({
      receiptId: receipt.receiptId,
      taskId: receipt.taskId,
      workflowRunId: receipt.workflowRunId,
      connectorId: receipt.connectorId,
      idempotencyKey: receipt.idempotencyKey,
      outcome: receipt.outcome,
      executedAt: receipt.executedAt,
      response: receipt.response,
      errorCode: receipt.errorCode,
      compensationStrategy: receipt.compensationStrategy,
      version: receipt.version,
      workspaceId: lease.workspaceId,
      traceId: lease.traceId ?? undefined,
    })
  } catch (storeErr) {
    logger.error("[http-connector] ActionReceipt 存库失败", { error: storeErr instanceof Error ? storeErr.message : String(storeErr) })
  }

  // 6. 强校验 ActionReceipt 并返回
  return ActionReceiptSchema.parse(receipt);
}
