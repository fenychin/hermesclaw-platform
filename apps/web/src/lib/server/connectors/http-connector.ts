import crypto from "crypto"
import { isIP } from "node:net"
import {
  ActionReceiptSchema,
  type ActionReceipt,
} from "@orrix/agent-os/event-contracts"
import {
  ConnectorLeaseSchema,
  HttpConnectorInputSchema,
  type ConnectorLease,
  type HttpConnectorInput,
} from "@orrix/agent-os/event-contracts"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { actorFromSession } from "@/lib/server/audit"
import { assertDnsResolvedSafe } from "@orrix/agent-os/adapter/browser"
import type { AuditRiskLevel } from "@/types"
import { storeReceipt } from "../receipt-store"
import { ZodError } from "zod"
import { logger } from "@/lib/logger"
import { validateChannelConfig, validateLeaseToken, LeaseTokenValidationError } from "@/lib/server/adapters/openclaw/channel-config"

// ─── SSRF 防护：内网 IP 黑名单 ──────────────────────────────────────────
const SSRF_BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "169.254.169.254",
])

function isPrivateIPv4(hostname: string): boolean {
  if (SSRF_BLOCKED_HOSTNAMES.has(hostname.toLowerCase())) return true
  const family = isIP(hostname)
  if (family === 4) {
    // P0 SSRF 修复（2026-09-03）：补全 0.0.0.0/8 与完整 CGNAT 100.64.0.0/10 段
    const blockedPrefixes = ["127.", "10.", "0.", "169.254."]
    if (blockedPrefixes.some((p) => hostname.startsWith(p))) return true
    const parts = hostname.split(".").map(Number)
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
    if (parts[0] === 192 && parts[1] === 168) return true
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true
  }
  // IPv6 字面量：阻断 loopback / link-local / ULA / unspecified（防 [::1] 绕过）
  if (family === 6) {
    const lower = hostname.toLowerCase()
    if (lower === "::1" || lower === "::") return true
    if (/^f[cd]/.test(lower)) return true // fc00::/7 ULA
    if (/^fe[89ab]/.test(lower)) return true // fe80::/10 link-local
  }
  return false
}

/**
 * SSRF 校验（静态结构 + DNS 解析后 IP 校验）。
 * P0 SSRF 修复（2026-09-03）：原先仅做 IPv4 字面量前缀检查，
 * IPv6 字面量（[::1]）、十进制 IP（http://2130706433/）、DNS rebinding 均可绕过。
 * 现复用 openclaw-adapter 统一护栏（checkSsrf 含数值 IP 简写识别 + IPv6 组阻断），
 * 并在 fetch 前主动解析 hostname 校验所有解析结果。
 */
async function validateUrlForSSRF(rawUrl: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error("[http-connector] SSRF blocked: invalid URL format")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`[http-connector] SSRF blocked: unsupported protocol "${parsed.protocol}"`)
  }
  if (isPrivateIPv4(parsed.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error(`[http-connector] SSRF blocked: target is internal/private IP (${parsed.hostname})`)
  }
  const dnsCheck = await assertDnsResolvedSafe(parsed.hostname.replace(/^\[|\]$/g, ""))
  if (!dnsCheck.ok) {
    throw new Error(`[http-connector] SSRF blocked: ${dnsCheck.reason ?? "DNS 解析命中私网范围"}`)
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
      throw new Error("[http-connector] input.url is required.");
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
  // TD-SPRINT-C-001: 移除 httpbin 兜底
  const url = resolvedInput.url;
  const body = (resolvedInput.body as Record<string, unknown>) || {};

  // 1.5 高危租约校验（AGENTS.md §3.5 / §6.6 物理写连接器租约回校验）
  // v3.44：委托给 ChannelConfigAdapter.validateLeaseToken（统一 channel registry 与 connector executor）
  if (lease.leaseId.startsWith('acp-') || lease.leaseId.startsWith('lease-')) {
    await validateLeaseToken(lease.leaseId, lease.workspaceId, {
      workflowRunId,
      traceId: lease.traceId ?? undefined,
      actor: lease.runtimeId || 'system',
    });
  }

  // 1.6 渠道注册校验（v3.44 — 确保 channelId 有活跃的 ConnectorLease）
  const isChannelRegistered = await validateChannelConfig(lease.connectorId, lease.workspaceId);
  if (!isChannelRegistered) {
    throw new LeaseTokenValidationError(
      `[http-connector] Channel ${lease.connectorId} has no active ConnectorLease. Register it via POST /api/openclaw/channels first.`
    );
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

  // 3.5 SSRF 防护：校验目标 URL 非内网地址（静态 + DNS 解析后校验）
  await validateUrlForSSRF(url);

  // 4. 执行真实 HTTP POST 交互
  // P0 SSRF/稳定性修复（2026-09-03）：
  //   a) redirect 改为 manual 逐跳校验（自动跟随会绕过 SSRF 校验重定向到内网）；
  //   b) 增加 30s AbortSignal 超时（原先无超时，挂死目标会占住 serverless 并发）。
  let outcome: "success" | "failure" = "success";
  let responseData: Record<string, unknown> = {};
  let errorCode: string | undefined = undefined;

  try {
    let res: Response | undefined = undefined;
    let currentUrl = url;
    let pendingBody: string | undefined = JSON.stringify(body);
    let isGetFollow = false;
    const MAX_HTTP_REDIRECTS = 3;
    for (let hop = 0; hop <= MAX_HTTP_REDIRECTS; hop++) {
      const hopRes = await fetch(currentUrl, {
        method: isGetFollow ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: pendingBody,
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      if (hopRes.status >= 300 && hopRes.status < 400) {
        const location = hopRes.headers.get("location");
        if (!location) { res = hopRes; break; }
        try { await hopRes.arrayBuffer() } catch { /* ignore */ }
        const nextUrl = new URL(location, currentUrl).toString();
        // 每一跳重新执行完整 SSRF 校验（静态 + DNS）
        await validateUrlForSSRF(nextUrl);
        if (hop === MAX_HTTP_REDIRECTS) {
          throw new Error("[http-connector] SSRF blocked: too many redirects");
        }
        currentUrl = nextUrl;
        // 307/308 保持 POST + body 重发；301/302/303 按 fetch 语义降级为 GET
        if (hopRes.status === 307 || hopRes.status === 308) {
          pendingBody = JSON.stringify(body);
        } else {
          pendingBody = undefined;
          isGetFollow = true;
        }
        continue;
      }
      res = hopRes;
      break;
    }
    if (!res) throw new Error("[http-connector] redirect loop exited unexpectedly");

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
