/**
 * Gmail REST 执行器（Google OAuth2）—— 对话内执行通道（2026-10-31 UIRR #031）
 *
 * 此前 gmail registryType 被借道 email/SMTP 口径（Gmail API 型无 SMTP 三元组
 * → 无通道）。现独立为 gmail kind，scope 对应模板默认：gmail.send + gmail.readonly。
 *
 * 动作：`gmail.profile`（只读验连）/ `gmail.send`（发信，MIME base64url）。
 * access_token 1 小时过期 → 401 自动刷新（合并持久化，同 #028/#030 范式）。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import { refreshGoogleAccessToken } from "@/lib/server/connectors/google-oauth";

const GMAIL_API_BASE = "https://gmail.googleapis.com";
const GMAIL_TIMEOUT_MS = 15_000;

export interface GmailAuthContext {
  accessToken: string;
  refreshToken: string | null;
  clientId: string | null;
  clientSecret: string | null;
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

export async function loadGmailAuth(
  workspaceId: string,
  connectorId: string,
): Promise<GmailAuthContext> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  if (!setup?.encryptedCredentials) {
    throw new Error("尚未完成 Gmail 授权：请在连接器页点「跳转授权」一键完成");
  }
  let creds: Record<string, string>;
  try {
    creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
  } catch {
    throw new Error("Gmail 连接器凭据数据异常，请重新授权");
  }
  if (!creds.accessToken) {
    throw new Error("Gmail 凭据缺少 access_token，请回到连接器页重新授权");
  }
  return {
    accessToken: await decryptCredential(creds.accessToken),
    refreshToken: creds.refreshToken ? (await decryptOrEmpty(creds.refreshToken)) || null : null,
    clientId: (await decryptOrEmpty(creds.GOOGLE_OAUTH_CLIENT_ID)) || null,
    clientSecret: (await decryptOrEmpty(creds.GOOGLE_OAUTH_CLIENT_SECRET)) || null,
    workspaceId,
    connectorId,
  };
}

/** 带 401 自动刷新重试的 Gmail API 调用 */
async function gmailApiFetch(
  url: string,
  init: { method: "GET" | "POST"; body?: string; headers?: Record<string, string> },
  auth: GmailAuthContext,
): Promise<Response> {
  const doFetch = (token: string) =>
    fetch(url, {
      method: init.method,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
      body: init.body,
      signal: AbortSignal.timeout(GMAIL_TIMEOUT_MS),
    });
  let resp = await doFetch(auth.accessToken);
  if (resp.status === 401 && auth.refreshToken) {
    let tokenInfo: Awaited<ReturnType<typeof refreshGoogleAccessToken>>;
    try {
      tokenInfo = await refreshGoogleAccessToken(auth.refreshToken, {
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
      });
    } catch (err) {
      throw new Error(
        `Gmail 凭证自动刷新失败（${err instanceof Error ? err.message : String(err)}）；请回到连接器页重新完成授权`,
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

function mapGmailApiError(status: number, bodyText: string): string {
  if (status === 401) return "Gmail 凭证已失效且自动刷新未成功，请回到连接器页重新完成授权";
  if (status === 403) return "Gmail 返回权限不足：请确认授权 scope 含 gmail.send 与 gmail.readonly";
  if (status === 429) return "Gmail 接口限流，请稍后重试";
  return `Gmail API 错误 HTTP ${status}: ${bodyText.slice(0, 200)}`;
}

// ============================================================
// ActionReceipt
// ============================================================

interface GmailReceiptInput {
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

async function storeActionReceipt(input: GmailReceiptInput): Promise<string> {
  const receiptId = `rcpt-gmail-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-gmail-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-gmail-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-gmail-${crypto.randomUUID()}`,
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
    logger.warn("[gmail-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}

// ============================================================
// 动作 1：gmail.profile（只读验连）
// ============================================================

export interface GmailCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface GmailProfileResult {
  emailAddress: string;
  messagesTotal?: number;
  historyId?: string;
}

/** GET /gmail/v1/users/me/profile */
export async function getGmailProfile(input: GmailCommonInput): Promise<GmailProfileResult> {
  const auth = await loadGmailAuth(input.workspaceId, input.connectorId);
  const resp = await gmailApiFetch(`${GMAIL_API_BASE}/gmail/v1/users/me/profile`, { method: "GET" }, auth);
  const bodyText = await resp.text();
  if (!resp.ok) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: `GMAIL_HTTP_${resp.status}`,
      failureReason: mapGmailApiError(resp.status, bodyText),
      compensationStrategy: "Read-only Gmail profile fetch. No compensation required.",
    });
    throw new Error(mapGmailApiError(resp.status, bodyText));
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    throw new Error(`Gmail API 返回非 JSON 响应: ${bodyText.slice(0, 150)}`);
  }
  const result: GmailProfileResult = {
    emailAddress: String(raw.emailAddress ?? ""),
    messagesTotal: typeof raw.messagesTotal === "number" ? raw.messagesTotal : undefined,
    historyId: typeof raw.historyId === "string" ? raw.historyId : undefined,
  };
  if (!result.emailAddress) {
    throw new Error(`Gmail profile 响应缺少 emailAddress: ${bodyText.slice(0, 150)}`);
  }
  await storeActionReceipt({
    ...input,
    outcome: "success",
    response: { emailAddress: result.emailAddress },
    compensationStrategy: "Read-only Gmail profile fetch. No compensation required (read-only).",
  });
  return result;
}

// ============================================================
// 动作 2：gmail.send（L3 写操作，审批/租约由调用方完成）
// ============================================================

export interface GmailSendInput extends GmailCommonInput {
  to: Array<{ address: string; name?: string }>;
  cc?: Array<{ address: string; name?: string }>;
  subject: string;
  bodyHtml: string;
  /** 缺省取授权邮箱（profile.emailAddress） */
  from?: string;
  actor?: string;
}

export interface GmailSendResult {
  receiptId: string;
  fromAddress: string;
  recipientCount: number;
  messageId?: string;
  latencyMs: number;
}

function formatAddress(a: { address: string; name?: string }): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/**
 * MIME 头注入净化（2026-10-31 自审）：Subject/地址/显示名拼接进 RFC822 头部，
 * CRLF 可注入额外头（Bcc 等）——剔除全部控制字符。地址由调用方 normalizeRecipients
 * 净化后的结构化对象再兜底一次。
 */
function stripHeaderControl(value: string): string {
  return value.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").trim();
}

/** POST /gmail/v1/users/me/messages/send（raw MIME base64url） */
export async function sendGmailMessage(input: GmailSendInput): Promise<GmailSendResult> {
  const startedAt = Date.now();
  const to = (input.to ?? []).filter((r) => r.address && r.address.includes("@"));
  if (to.length === 0) throw new Error("gmail.send 缺少有效收件人 params.to");
  if (!input.subject?.trim()) throw new Error("gmail.send 缺少 params.subject");
  if (!input.bodyHtml?.trim()) throw new Error("gmail.send 缺少正文 params.bodyHtml");
  const cc = (input.cc ?? []).filter((r) => r.address && r.address.includes("@"));

  const auth = await loadGmailAuth(input.workspaceId, input.connectorId);
  const profile = await getGmailProfile({
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
  });
  const fromAddress = input.from?.trim() || profile.emailAddress;

  const headers = [
    `From: ${stripHeaderControl(formatAddress({ address: fromAddress }))}`,
    `To: ${stripHeaderControl(to.map(formatAddress).join(", "))}`,
    ...(cc.length > 0 ? [`Cc: ${stripHeaderControl(cc.map(formatAddress).join(", "))}`] : []),
    `Subject: ${stripHeaderControl(input.subject.trim())}`,
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="UTF-8"',
  ];
  const mime = `${headers.join("\r\n")}\r\n\r\n${input.bodyHtml}`;
  const raw = Buffer.from(mime, "utf-8").toString("base64url");

  let resp: Response;
  try {
    resp = await gmailApiFetch(
      `${GMAIL_API_BASE}/gmail/v1/users/me/messages/send`,
      { method: "POST", body: JSON.stringify({ raw }) },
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
      errorCode: "GMAIL_REQUEST_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Request failed before reaching Google. No external side effect.",
    });
    throw err;
  }
  const bodyText = await resp.text();
  if (!resp.ok) {
    const message = mapGmailApiError(resp.status, bodyText);
    const receiptId = await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: `GMAIL_HTTP_${resp.status}`,
      failureReason: message,
      compensationStrategy: "Email rejected by Gmail before send. No external side effect.",
    });
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.GMAIL_FAILED,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `Gmail 发信失败（HTTP ${resp.status}；receipt ${receiptId}）`,
      contextSnapshot: { action: "gmail.send", fromAddress },
    }).catch(() => {});
    throw new Error(`${message}（receipt ${receiptId}）`);
  }

  let parsed: { id?: string; threadId?: string };
  try {
    parsed = JSON.parse(bodyText) as { id?: string; threadId?: string };
  } catch {
    parsed = {};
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
    response: { fromAddress, recipientCount: to.length + cc.length, messageId: parsed.id },
    compensationStrategy:
      "Email once accepted by Gmail cannot be recalled. Failures before acceptance have no side effect.",
  });
  void writeAuditLog({
    actor: input.actor ?? "system",
    action: AuditAction.GMAIL_SENT,
    targetType: "connector",
    targetId: input.connectorId,
    riskLevel: "high",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    detail: `Gmail 发信成功（收件人 ${to.length} 个，抄送 ${cc.length} 个；receipt ${receiptId}）`,
    contextSnapshot: { action: "gmail.send", fromAddress, messageId: parsed.id },
  }).catch(() => {});
  return {
    receiptId,
    fromAddress,
    recipientCount: to.length,
    messageId: parsed.id,
    latencyMs: Date.now() - startedAt,
  };
}
