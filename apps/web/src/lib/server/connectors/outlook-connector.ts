/**
 * Outlook REST 执行器（Microsoft Graph）—— 对话内执行通道（2026-10-31 UIRR #031）
 *
 * 此前 outlook registryType 被借道 email/SMTP 口径（Graph API 型无 SMTP 三元组
 * → 无通道）。现独立为 outlook kind，scope 对应模板默认：Mail.Read + Mail.Send。
 *
 * 动作：`outlook.profile`（只读验连，GET /me）/ `outlook.send`（POST /me/sendMail）。
 * access_token 约 1 小时过期 → 401 自动刷新（合并持久化，#028/#030 范式）。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import { refreshMicrosoftAccessToken } from "@/lib/server/connectors/microsoft-oauth";

const GRAPH_API_BASE = "https://graph.microsoft.com/v1.0";
const GRAPH_TIMEOUT_MS = 15_000;

export interface OutlookAuthContext {
  accessToken: string;
  refreshToken: string | null;
  clientId: string | null;
  clientSecret: string | null;
  tenantId: string | null;
  workspaceId: string;
  connectorId: string;
}

async function decryptOrEmpty(encrypted: string | undefined): Promise<string> {
  if (!encrypted) return "";
  try {
    return await decryptCredential(encrypted);
  } catch {
    return "";
  }
}

export async function loadOutlookAuth(
  workspaceId: string,
  connectorId: string,
): Promise<OutlookAuthContext> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  if (!setup?.encryptedCredentials) {
    throw new Error("尚未完成 Outlook 授权：请在连接器页点「跳转授权」一键完成");
  }
  let creds: Record<string, string>;
  try {
    creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
  } catch {
    throw new Error("Outlook 连接器凭据数据异常，请重新授权");
  }
  if (!creds.accessToken) {
    throw new Error("Outlook 凭据缺少 access_token，请回到连接器页重新授权");
  }
  return {
    accessToken: await decryptCredential(creds.accessToken),
    refreshToken: creds.refreshToken ? (await decryptOrEmpty(creds.refreshToken)) || null : null,
    clientId: (await decryptOrEmpty(creds.MS_AUTH_CLIENT_ID)) || null,
    clientSecret: (await decryptOrEmpty(creds.MS_AUTH_CLIENT_SECRET)) || null,
    tenantId: (await decryptOrEmpty(creds.MS_AUTH_TENANT_ID)) || null,
    workspaceId,
    connectorId,
  };
}

/** 带 401 自动刷新重试的 Graph API 调用（MS 通常轮换 refresh_token，需持久化新值） */
async function graphApiFetch(
  url: string,
  init: { method: "GET" | "POST"; body?: string },
  auth: OutlookAuthContext,
): Promise<Response> {
  const doFetch = (token: string) =>
    fetch(url, {
      method: init.method,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: init.body,
      signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
  let resp = await doFetch(auth.accessToken);
  if (resp.status === 401 && auth.refreshToken) {
    let tokenInfo: Awaited<ReturnType<typeof refreshMicrosoftAccessToken>>;
    try {
      tokenInfo = await refreshMicrosoftAccessToken(auth.refreshToken, {
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        tenantId: auth.tenantId,
      });
    } catch (err) {
      throw new Error(
        `Outlook 凭证自动刷新失败（${err instanceof Error ? err.message : String(err)}）；请回到连接器页重新完成授权`,
      );
    }
    const setup = await prisma.connectorSetup.findUnique({
      where: { workspaceId_connectorId: { workspaceId: auth.workspaceId, connectorId: auth.connectorId } },
      select: { encryptedCredentials: true },
    });
    const prev: Record<string, string> = (() => {
      try {
        return JSON.parse(setup?.encryptedCredentials ?? "{}") as Record<string, string>;
      } catch {
        return {};
      }
    })();
    await prisma.connectorSetup.updateMany({
      where: { workspaceId: auth.workspaceId, connectorId: auth.connectorId },
      data: {
        encryptedCredentials: JSON.stringify({
          ...prev,
          accessToken: await encryptCredential(tokenInfo.accessToken),
          ...(tokenInfo.refreshToken ? { refreshToken: await encryptCredential(tokenInfo.refreshToken) } : {}),
        }),
        updatedAt: new Date(),
      },
    });
    auth.accessToken = tokenInfo.accessToken;
    resp = await doFetch(tokenInfo.accessToken);
  }
  return resp;
}

function mapGraphApiError(status: number, bodyText: string): string {
  if (status === 401) return "Outlook 凭证已失效且自动刷新未成功，请回到连接器页重新完成授权";
  if (status === 403) return "Outlook 返回权限不足：请确认授权 scope 含 Mail.Send 与 Mail.Read";
  if (status === 429) return "Microsoft Graph 接口限流，请稍后重试";
  return `Microsoft Graph 错误 HTTP ${status}: ${bodyText.slice(0, 200)}`;
}

interface OutlookReceiptInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeActionReceipt(input: OutlookReceiptInput): Promise<string> {
  const receiptId = `rcpt-outlook-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-outlook-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-outlook-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-outlook-${crypto.randomUUID()}`,
      outcome: input.outcome,
      executedAt: new Date().toISOString(),
      response: input.response,
      errorCode: input.errorCode,
      failureReason: input.failureReason,
      workspaceId: input.workspaceId,
      traceId: input.traceId ?? input.lease?.traceId,
      compensationStrategy: input.compensationStrategy,
      version: ACTION_RECEIPT_VERSION,
    });
  } catch (err) {
    logger.warn("[outlook-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}

// ============================================================
// 动作 1：outlook.profile（只读验连）
// ============================================================

export interface OutlookCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface OutlookProfileResult {
  displayName?: string;
  email: string;
}

/** GET /me?$select=displayName,mail,userPrincipalName */
export async function getOutlookProfile(input: OutlookCommonInput): Promise<OutlookProfileResult> {
  const auth = await loadOutlookAuth(input.workspaceId, input.connectorId);
  const resp = await graphApiFetch(
    `${GRAPH_API_BASE}/me?$select=displayName,mail,userPrincipalName`,
    { method: "GET" },
    auth,
  );
  const bodyText = await resp.text();
  if (!resp.ok) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: `OUTLOOK_HTTP_${resp.status}`,
      failureReason: mapGraphApiError(resp.status, bodyText),
      compensationStrategy: "Read-only Outlook profile fetch. No compensation required.",
    });
    throw new Error(mapGraphApiError(resp.status, bodyText));
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    throw new Error(`Microsoft Graph 返回非 JSON 响应: ${bodyText.slice(0, 150)}`);
  }
  const email =
    (typeof raw.mail === "string" && raw.mail) ||
    (typeof raw.userPrincipalName === "string" ? raw.userPrincipalName : "");
  if (!email) {
    throw new Error(`Outlook profile 响应缺少邮箱: ${bodyText.slice(0, 150)}`);
  }
  const result: OutlookProfileResult = {
    displayName: typeof raw.displayName === "string" ? raw.displayName : undefined,
    email,
  };
  await storeActionReceipt({
    ...input,
    outcome: "success",
    response: { email: result.email },
    compensationStrategy: "Read-only Outlook profile fetch. No compensation required (read-only).",
  });
  return result;
}

// ============================================================
// 动作 2：outlook.send（L3 写操作，审批/租约由调用方完成）
// ============================================================

export interface OutlookSendInput extends OutlookCommonInput {
  to: Array<{ address: string; name?: string }>;
  cc?: Array<{ address: string; name?: string }>;
  subject: string;
  bodyHtml: string;
  /** Graph /me/sendMail 默认用授权邮箱本身，一般无需指定 */
  from?: string;
  actor?: string;
}

export interface OutlookSendResult {
  receiptId: string;
  recipientCount: number;
  latencyMs: number;
}

/** POST /me/sendMail */
export async function sendOutlookMessage(input: OutlookSendInput): Promise<OutlookSendResult> {
  const startedAt = Date.now();
  const to = (input.to ?? []).filter((r) => r.address && r.address.includes("@"));
  if (to.length === 0) throw new Error("outlook.send 缺少有效收件人 params.to");
  if (!input.subject?.trim()) throw new Error("outlook.send 缺少 params.subject");
  if (!input.bodyHtml?.trim()) throw new Error("outlook.send 缺少正文 params.bodyHtml");
  const cc = (input.cc ?? []).filter((r) => r.address && r.address.includes("@"));

  const auth = await loadOutlookAuth(input.workspaceId, input.connectorId);
  const payload = {
    message: {
      subject: input.subject.trim(),
      body: { contentType: "HTML", content: input.bodyHtml },
      toRecipients: to.map((r) => ({ emailAddress: { address: r.address, name: r.name } })),
      ...(cc.length > 0
        ? { ccRecipients: cc.map((r) => ({ emailAddress: { address: r.address, name: r.name } })) }
        : {}),
    },
    saveToSentItems: true,
  };

  let resp: Response;
  try {
    resp = await graphApiFetch(
      `${GRAPH_API_BASE}/me/sendMail`,
      { method: "POST", body: JSON.stringify(payload) },
      auth,
    );
  } catch (err) {
    await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: "OUTLOOK_REQUEST_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Request failed before reaching Microsoft. No external side effect.",
    });
    throw err;
  }
  // sendMail 成功返回 202 Accepted（无 body）
  if (!resp.ok && resp.status !== 202) {
    const bodyText = await resp.text();
    const message = mapGraphApiError(resp.status, bodyText);
    const receiptId = await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: `OUTLOOK_HTTP_${resp.status}`,
      failureReason: message,
      compensationStrategy: "Email rejected by Graph before send. No external side effect.",
    });
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.OUTLOOK_FAILED,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `Outlook 发信失败（HTTP ${resp.status}；receipt ${receiptId}）`,
      contextSnapshot: { action: "outlook.send" },
    }).catch(() => {});
    throw new Error(`${message}（receipt ${receiptId}）`);
  }
  const receiptId = await storeActionReceipt({
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
    lease: input.lease,
    idempotencyKey: input.idempotencyKey,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    outcome: "success",
    // §3.3.1 隐私口径：不落正文/主题/收件人地址
    response: { recipientCount: to.length + cc.length, status: resp.status },
    compensationStrategy:
      "Email once accepted by Graph cannot be recalled. Failures before acceptance have no side effect.",
  });
  void writeAuditLog({
    actor: input.actor ?? "system",
    action: AuditAction.OUTLOOK_SENT,
    targetType: "connector",
    targetId: input.connectorId,
    riskLevel: "high",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    detail: `Outlook 发信成功（收件人 ${to.length} 个，抄送 ${cc.length} 个；receipt ${receiptId}）`,
    contextSnapshot: { action: "outlook.send" },
  }).catch(() => {});
  return { receiptId, recipientCount: to.length, latencyMs: Date.now() - startedAt };
}
