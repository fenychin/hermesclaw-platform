/**
 * SendGrid REST 执行器（v3 API）—— 对话内执行通道（2026-10-31 UIRR #031）
 *
 * 此前 sendgrid registryType 被借道 email/SMTP 口径（SendGrid 是 API Key 型，
 * 无 SMTP 三元组 → 无通道）。现独立为 sendgrid kind。
 *
 * 动作：`sendgrid.verify`（GET /v3/scopes，只读验连）/
 *      `sendgrid.send`（POST /v3/mail/send；from 缺省取配置的
 *      SENDGRID_FROM_EMAIL 或首个已验证发件人）。
 * 凭据：ConnectorSetup 加密 SENDGRID_API_KEY（连接器表单保存）> process.env。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const SENDGRID_API_BASE = () => {
  const raw = process.env.SENDGRID_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : "https://api.sendgrid.com";
};
const SENDGRID_TIMEOUT_MS = 15_000;

async function decryptOrEmpty(encrypted: string | undefined): Promise<string> {
  if (!encrypted) return "";
  try {
    return await decryptCredential(encrypted);
  } catch {
    return "";
  }
}

export async function loadSendGridAuth(
  workspaceId: string,
  connectorId: string,
): Promise<string> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  let apiKey = "";
  if (setup?.encryptedCredentials) {
    try {
      const creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
      apiKey =
        (await decryptOrEmpty(creds.SENDGRID_API_KEY)) || (await decryptOrEmpty(creds.apiKey));
    } catch {
      /* 走 env 回退 */
    }
  }
  if (!apiKey) {
    apiKey = process.env.SENDGRID_API_KEY?.trim() ?? "";
  }
  if (!apiKey) {
    throw new Error("尚未配置 SendGrid API Key：请在连接器配置页填入（SG. 开头，控制台 Settings → API Keys 创建）");
  }
  return apiKey;
}

async function sendgridApiFetch(
  method: "GET" | "POST",
  api: string,
  apiKey: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${SENDGRID_API_BASE()}${api}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(SENDGRID_TIMEOUT_MS),
  });
}

function mapSendGridError(status: number, bodyText: string): string {
  let detail = bodyText.slice(0, 200);
  try {
    const raw = JSON.parse(bodyText) as { errors?: Array<{ message?: string }> };
    if (Array.isArray(raw.errors) && raw.errors[0]?.message) detail = raw.errors.map((e) => e.message).join("; ");
  } catch {
    /* 保留原文 */
  }
  if (status === 401) return `SendGrid API Key 无效，请回到连接器页重新配置（${detail}）`;
  if (status === 403) return `SendGrid 权限不足：请确认 API Key 含 mail.send 权限（${detail}）`;
  if (status === 429) return "SendGrid 接口限流，请稍后重试";
  return `SendGrid API 错误 HTTP ${status}: ${detail}`;
}

interface SendGridReceiptInput {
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

async function storeActionReceipt(input: SendGridReceiptInput): Promise<string> {
  const receiptId = `rcpt-sendgrid-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-sendgrid-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-sendgrid-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-sendgrid-${crypto.randomUUID()}`,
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
    logger.warn("[sendgrid-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}

// ============================================================
// 动作 1：sendgrid.verify（只读验连）
// ============================================================

export interface SendGridCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface SendGridVerifyResult {
  scopes: string[];
  verifiedSenders: string[];
}

/** GET /v3/scopes + /v3/verified_senders（只读验连） */
export async function verifySendGridConnection(
  input: SendGridCommonInput,
): Promise<SendGridVerifyResult> {
  const apiKey = await loadSendGridAuth(input.workspaceId, input.connectorId);
  try {
    const scopesResp = await sendgridApiFetch("GET", "/v3/scopes", apiKey);
    const scopesText = await scopesResp.text();
    if (!scopesResp.ok) throw new Error(mapSendGridError(scopesResp.status, scopesText));
    const scopesRaw = JSON.parse(scopesText) as { scopes?: string[] };

    let verifiedSenders: string[] = [];
    const sendersResp = await sendgridApiFetch("GET", "/v3/verified_senders?limit=10", apiKey);
    if (sendersResp.ok) {
      const sendersRaw = (await sendersResp.json()) as { results?: Array<Record<string, unknown>> };
      verifiedSenders = (sendersRaw.results ?? [])
        .map((s) => String(s.from_email ?? ""))
        .filter((e) => e.length > 0)
        .slice(0, 10);
    }

    const result: SendGridVerifyResult = {
      scopes: scopesRaw.scopes ?? [],
      verifiedSenders,
    };
    await storeActionReceipt({
      ...input,
      outcome: "success",
      response: { scopeCount: result.scopes.length, verifiedSenderCount: verifiedSenders.length },
      compensationStrategy: "Read-only SendGrid verification. No compensation required (read-only).",
    });
    return result;
  } catch (err) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: "SENDGRID_VERIFY_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Read-only SendGrid verification failed. No compensation required.",
    });
    throw err;
  }
}

// ============================================================
// 动作 2：sendgrid.send（L2 写操作，门禁随连接器声明）
// ============================================================

export interface SendGridSendInput extends SendGridCommonInput {
  to: Array<{ address: string; name?: string }>;
  subject: string;
  bodyHtml: string;
  /** 缺省取配置 SENDGRID_FROM_EMAIL 或首个已验证发件人 */
  from?: string;
  actor?: string;
}

export interface SendGridSendResult {
  receiptId: string;
  fromAddress: string;
  recipientCount: number;
  latencyMs: number;
}

/** POST /v3/mail/send（202 Accepted） */
export async function sendSendGridMessage(input: SendGridSendInput): Promise<SendGridSendResult> {
  const startedAt = Date.now();
  const to = (input.to ?? []).filter((r) => r.address && r.address.includes("@"));
  if (to.length === 0) throw new Error("sendgrid.send 缺少有效收件人 params.to");
  if (!input.subject?.trim()) throw new Error("sendgrid.send 缺少 params.subject");
  if (!input.bodyHtml?.trim()) throw new Error("sendgrid.send 缺少正文 params.bodyHtml");

  const apiKey = await loadSendGridAuth(input.workspaceId, input.connectorId);

  // from：显式 params.from > 配置 SENDGRID_FROM_EMAIL（ConnectorSetup/env）> 首个已验证发件人
  let fromAddress = input.from?.trim() || process.env.SENDGRID_FROM_EMAIL?.trim() || "";
  if (!fromAddress) {
    try {
      const creds = await prisma.connectorSetup.findUnique({
        where: { workspaceId_connectorId: { workspaceId: input.workspaceId, connectorId: input.connectorId } },
        select: { encryptedCredentials: true },
      });
      if (creds?.encryptedCredentials) {
        const parsed = JSON.parse(creds.encryptedCredentials) as Record<string, string>;
        fromAddress = (await decryptOrEmpty(parsed.SENDGRID_FROM_EMAIL)) || "";
      }
    } catch {
      /* 继续走已验证发件人 */
    }
  }
  if (!fromAddress) {
    const verify = await verifySendGridConnection({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
    });
    fromAddress = verify.verifiedSenders[0] ?? "";
  }
  if (!fromAddress) {
    throw new Error(
      "无法确定发件人：请在 params.from 指定，或先在 SendGrid 完成发件人验证（Settings → Sender Authentication）",
    );
  }

  const payload = {
    personalizations: [
      {
        to: to.map((r) => ({ email: r.address, ...(r.name ? { name: r.name } : {}) })),
      },
    ],
    from: { email: fromAddress },
    subject: input.subject.trim(),
    content: [{ type: "text/html", value: input.bodyHtml }],
  };

  let resp: Response;
  try {
    resp = await sendgridApiFetch("POST", "/v3/mail/send", apiKey, payload);
  } catch (err) {
    await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: "SENDGRID_REQUEST_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Request failed before reaching SendGrid. No external side effect.",
    });
    throw err;
  }
  // 成功返回 202 Accepted（无 body）
  if (resp.status !== 202) {
    const bodyText = await resp.text();
    const message = mapSendGridError(resp.status, bodyText);
    const receiptId = await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: `SENDGRID_HTTP_${resp.status}`,
      failureReason: message,
      compensationStrategy: "Email rejected by SendGrid before send. No external side effect.",
    });
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.SENDGRID_FAILED,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "medium",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `SendGrid 发信失败（HTTP ${resp.status}；receipt ${receiptId}）`,
      contextSnapshot: { action: "sendgrid.send", fromAddress },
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
    response: { fromAddress, recipientCount: to.length, status: resp.status },
    compensationStrategy:
      "Email once accepted by SendGrid cannot be recalled. Failures before acceptance have no side effect.",
  });
  void writeAuditLog({
    actor: input.actor ?? "system",
    action: AuditAction.SENDGRID_SENT,
    targetType: "connector",
    targetId: input.connectorId,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    detail: `SendGrid 发信成功（收件人 ${to.length} 个；receipt ${receiptId}）`,
    contextSnapshot: { action: "sendgrid.send", fromAddress },
  }).catch(() => {});
  return { receiptId, fromAddress, recipientCount: to.length, latencyMs: Date.now() - startedAt };
}
