/**
 * WhatsApp Cloud API 执行器 —— 对话内执行通道（2026-10-31 UIRR #030）
 *
 * 一键化设计（用户要求最少步骤）：用户只需配置 1 个 WhatsApp Business 长期
 * Token（Meta Business Suite → System User → 永久令牌），phoneNumberId 由本
 * 执行器自动发现（/me/whatsapp_business_accounts → /{wabaId}/phone_numbers），
 * WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_BUSINESS_ACCOUNT_ID 均为可选。
 *
 * 凭据优先级：ConnectorSetup 加密 accessToken/phoneNumberId（连接器表单保存）
 *   > process.env（行业包原有 requiredEnvVars 契约）。
 *
 * 动作：
 *   - `whatsapp.verify`（只读验连）：返回电话号码/认证名/质量评级
 *   - `whatsapp.send`（写）：发送文本消息（params: { to, message }）
 *
 * 说明：Meta 长期 System User Token 无刷新流——401 即提示重新配置。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const WHATSAPP_API_TIMEOUT_MS = 15_000;

function graphApiBase(): string {
  const raw = process.env.WHATSAPP_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : "https://graph.facebook.com/v21.0";
}

export interface WhatsAppAuthContext {
  accessToken: string;
  /** 可缺省：verify 时自动发现并回填（内存态） */
  phoneNumberId: string | null;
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

/** 装载 WhatsApp 凭据：ConnectorSetup 加密区 > process.env（行业包原契约） */
export async function loadWhatsAppAuth(
  workspaceId: string,
  connectorId: string,
): Promise<WhatsAppAuthContext> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  let accessToken = "";
  let phoneNumberId: string | null = null;
  if (setup?.encryptedCredentials) {
    try {
      const creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
      accessToken = (await decryptOrEmpty(creds.WHATSAPP_ACCESS_TOKEN)) ||
        (await decryptOrEmpty(creds.accessToken));
      phoneNumberId =
        (await decryptOrEmpty(creds.WHATSAPP_PHONE_NUMBER_ID)) ||
        (await decryptOrEmpty(creds.phoneNumberId)) ||
        null;
    } catch {
      /* 凭据格式异常走 env 回退 */
    }
  }
  if (!accessToken) {
    accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  }
  if (!phoneNumberId) {
    phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || null;
  }
  if (!accessToken) {
    throw new Error(
      "尚未配置 WhatsApp Token：请在连接器配置页填入 WhatsApp Business 长期 Token（1 个字段即可，电话号码 ID 将自动发现）",
    );
  }
  return { accessToken, phoneNumberId, workspaceId, connectorId };
}

/** Meta Graph API 错误 → 用户可读信息 */
function mapMetaApiError(status: number, bodyText: string): string {
  let detail = bodyText.slice(0, 200);
  try {
    const raw = JSON.parse(bodyText) as { error?: { message?: string; code?: number } };
    if (raw.error?.message) detail = `${raw.error.code ?? ""} ${raw.error.message}`.trim();
  } catch {
    /* 保留原文 */
  }
  if (status === 401) return `WhatsApp Token 无效或已过期，请回到连接器页重新配置 Token（${detail}）`;
  if (status === 403) return `WhatsApp 权限不足：请确认 Token 含 whatsapp_business_messaging 权限且号码已上线（${detail}）`;
  if (status === 429) return "WhatsApp 接口限流，请稍后重试";
  return `WhatsApp API 错误 HTTP ${status}: ${detail}`;
}

async function graphFetch(
  url: string,
  init: { method: "GET" | "POST"; body?: string },
  auth: WhatsAppAuthContext,
): Promise<Response> {
  return fetch(url, {
    method: init.method,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${auth.accessToken}`,
    },
    body: init.body,
    signal: AbortSignal.timeout(WHATSAPP_API_TIMEOUT_MS),
  });
}

/** Meta API 调用失败（带 HTTP 状态码，供审批/回执层区分错误类型） */
export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "WhatsAppApiError";
  }
}

export interface WhatsAppDiscoveredAccount {
  phoneNumberId: string;
  wabaId: string | null;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  accountMode?: string;
}

async function graphGetText(
  url: string,
  accessToken: string,
): Promise<{ ok: boolean; status: number; text: string }> {
  const resp = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(WHATSAPP_API_TIMEOUT_MS),
  });
  return { ok: resp.ok, status: resp.status, text: await resp.text() };
}

function parseGraphList<T>(text: string, label: string): T[] {
  try {
    const parsed = JSON.parse(text) as { data?: T[] };
    return Array.isArray(parsed.data) ? parsed.data : [];
  } catch {
    throw new WhatsAppApiError(`WhatsApp ${label}响应异常: ${text.slice(0, 150)}`);
  }
}

/**
 * 一键化核心：用「即将保存的 Token」真实校验并自动发现账号信息。
 *
 * 与 verifyWhatsAppConnection 的区别：本函数不读 DB/env、不写回执，专供
 * `POST /api/connectors/:id/setup` 在落库前校验用户刚粘贴的 Token —— 否则
 * 保存只会写一段未验证的密文并直接标 connected（假成功）。
 *
 * 发现顺序：/me/whatsapp_business_accounts → /{wabaId}/phone_numbers → 号码详情。
 * 系统用户 Token 下 /me 可能不可用；此时若用户显式提供了电话号码 ID，仍可验通。
 */
export async function verifyWhatsAppCredentials(
  accessToken: string,
  explicitPhoneNumberId?: string | null,
): Promise<WhatsAppDiscoveredAccount> {
  const token = accessToken.trim();
  if (!token) {
    throw new WhatsAppApiError(
      "尚未配置 WhatsApp Token：请填入 WhatsApp Business 长期 Token（1 个字段即可，电话号码 ID 将自动发现）",
    );
  }
  const base = graphApiBase();
  const explicit = explicitPhoneNumberId?.trim() || null;

  let wabaId: string | null = null;
  const wabaResp = await graphGetText(
    `${base}/me/whatsapp_business_accounts?fields=id,name&limit=5`,
    token,
  );
  if (wabaResp.ok) {
    wabaId =
      parseGraphList<{ id?: string }>(wabaResp.text, "WABA 列表").find(
        (w) => typeof w.id === "string",
      )?.id ?? null;
    if (!wabaId && !explicit) {
      throw new WhatsAppApiError(
        "Token 下未发现 WhatsApp Business 账户：请确认 Token 关联了 WABA，或手动填入电话号码 ID",
      );
    }
  } else if (!explicit) {
    throw new WhatsAppApiError(
      mapMetaApiError(wabaResp.status, wabaResp.text),
      wabaResp.status,
    );
  }

  let phoneNumberId = explicit;
  if (!phoneNumberId) {
    const pnResp = await graphGetText(
      `${base}/${wabaId}/phone_numbers?fields=id,display_phone_number&limit=5`,
      token,
    );
    if (!pnResp.ok) {
      throw new WhatsAppApiError(mapMetaApiError(pnResp.status, pnResp.text), pnResp.status);
    }
    phoneNumberId =
      parseGraphList<{ id?: string }>(pnResp.text, "电话号码列表").find(
        (p) => typeof p.id === "string",
      )?.id ?? null;
    if (!phoneNumberId) {
      throw new WhatsAppApiError("WABA 下未发现电话号码：请在 Meta Business Suite 完成号码注册");
    }
  }

  const detailResp = await graphGetText(
    `${base}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,account_mode`,
    token,
  );
  if (!detailResp.ok) {
    throw new WhatsAppApiError(
      mapMetaApiError(detailResp.status, detailResp.text),
      detailResp.status,
    );
  }
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(detailResp.text) as Record<string, unknown>;
  } catch {
    throw new WhatsAppApiError(`WhatsApp API 返回非 JSON 响应: ${detailResp.text.slice(0, 150)}`);
  }
  return {
    phoneNumberId,
    wabaId,
    displayPhoneNumber:
      typeof raw.display_phone_number === "string" ? raw.display_phone_number : undefined,
    verifiedName: typeof raw.verified_name === "string" ? raw.verified_name : undefined,
    qualityRating: typeof raw.quality_rating === "string" ? raw.quality_rating : undefined,
    accountMode: typeof raw.account_mode === "string" ? raw.account_mode : undefined,
  };
}

/**
 * 自动发现电话号码 ID（保留旧导出，内部复用完整校验流程）。
 * GET /me/whatsapp_business_accounts → 首个 WABA → /{wabaId}/phone_numbers → 首个号码。
 */
export async function discoverPhoneNumberId(
  auth: WhatsAppAuthContext,
): Promise<string> {
  const account = await verifyWhatsAppCredentials(auth.accessToken, auth.phoneNumberId);
  return account.phoneNumberId;
}

// ============================================================
// 动作 1：whatsapp.verify（只读验连）
// ============================================================

export interface WhatsAppCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface WhatsAppVerifyResult {
  phoneNumberId: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  accountMode?: string;
  discovered: boolean;
}

/** GET /{phoneNumberId}?fields=... —— 连通性只读验证（号码 ID 可自动发现） */
export async function verifyWhatsAppConnection(
  input: WhatsAppCommonInput,
): Promise<WhatsAppVerifyResult> {
  const auth = await loadWhatsAppAuth(input.workspaceId, input.connectorId);
  const discovered = !auth.phoneNumberId;
  let account: WhatsAppDiscoveredAccount;
  try {
    account = await verifyWhatsAppCredentials(auth.accessToken, auth.phoneNumberId);
  } catch (err) {
    const apiError = err instanceof WhatsAppApiError ? err : null;
    const failureReason = err instanceof Error ? err.message : String(err);
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: apiError?.status
        ? `WHATSAPP_HTTP_${apiError.status}`
        : "WHATSAPP_REQUEST_FAILED",
      failureReason,
      compensationStrategy: "Read-only WhatsApp phone verification. No compensation required.",
    });
    throw err;
  }
  const result: WhatsAppVerifyResult = {
    phoneNumberId: account.phoneNumberId,
    displayPhoneNumber: account.displayPhoneNumber,
    verifiedName: account.verifiedName,
    qualityRating: account.qualityRating,
    accountMode: account.accountMode,
    discovered,
  };
  await storeActionReceipt({
    ...input,
    outcome: "success",
    response: { phoneNumberId: account.phoneNumberId, discovered, qualityRating: result.qualityRating ?? null },
    compensationStrategy:
      "This action performed a read-only WhatsApp phone verification. No compensation required (read-only).",
  });
  return result;
}

// ============================================================
// 动作 2：whatsapp.send（写操作，L2——门禁随连接器声明）
// ============================================================

export interface WhatsAppSendInput extends WhatsAppCommonInput {
  /** 收件人 E.164 号码（如 8613800000000，不带 +） */
  to: string;
  message: string;
  actor?: string;
}

export interface WhatsAppSendResult {
  receiptId: string;
  phoneNumberId: string;
  to: string;
  messageId?: string;
  latencyMs: number;
}

/** POST /{phoneNumberId}/messages —— 发送文本消息 */
export async function sendWhatsAppMessage(input: WhatsAppSendInput): Promise<WhatsAppSendResult> {
  const startedAt = Date.now();
  const to = input.to?.replace(/[^\d]/g, "");
  if (!to) throw new Error("whatsapp.send 缺少有效收件人号码 params.to（E.164 数字，不带 +）");
  if (!input.message?.trim()) throw new Error("whatsapp.send 缺少 params.message");

  const auth = await loadWhatsAppAuth(input.workspaceId, input.connectorId);
  let phoneNumberId = auth.phoneNumberId;
  if (!phoneNumberId) {
    phoneNumberId = await discoverPhoneNumberId(auth);
  }

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { preview_url: false, body: input.message.trim() },
  };

  let resp: Response;
  try {
    resp = await graphFetch(
      `${graphApiBase()}/${phoneNumberId}/messages`,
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
      errorCode: "WHATSAPP_REQUEST_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Request failed before reaching Meta. No external side effect.",
    });
    throw err;
  }
  const bodyText = await resp.text();
  if (!resp.ok) {
    const message = mapMetaApiError(resp.status, bodyText);
    const receiptId = await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: `WHATSAPP_HTTP_${resp.status}`,
      failureReason: message,
      compensationStrategy: "Message rejected by Meta before send. No external side effect.",
    });
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.WHATSAPP_FAILED,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "medium",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `WhatsApp 发信失败（HTTP ${resp.status}；receipt ${receiptId}）`,
      contextSnapshot: { action: "whatsapp.send", phoneNumberId },
    }).catch(() => {});
    void logger.warn("whatsapp.send 失败", { connectorId: input.connectorId, status: resp.status });
    throw new Error(`${message}（receipt ${receiptId}）`);
  }

  let parsed: { messages?: Array<{ id?: string }> };
  try {
    parsed = JSON.parse(bodyText) as { messages?: Array<{ id?: string }> };
  } catch {
    parsed = {};
  }
  const messageId = parsed.messages?.[0]?.id;
  const receiptId = await storeActionReceipt({
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
    lease: input.lease,
    idempotencyKey: input.idempotencyKey,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    outcome: "success",
    // §3.3.1 隐私口径：不落消息正文与收件人号码，仅计数/ID
    response: { phoneNumberId, recipientCount: 1, messageId },
    compensationStrategy:
      "WhatsApp message once accepted by Meta cannot be recalled. Failures before acceptance have no side effect.",
  });
  void writeAuditLog({
    actor: input.actor ?? "system",
    action: AuditAction.WHATSAPP_SENT,
    targetType: "connector",
    targetId: input.connectorId,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    detail: `WhatsApp 发信成功（1 个收件人；receipt ${receiptId}）`,
    contextSnapshot: { action: "whatsapp.send", phoneNumberId, messageId },
  }).catch(() => {});
  return {
    receiptId,
    phoneNumberId,
    to,
    messageId,
    latencyMs: Date.now() - startedAt,
  };
}

// ============================================================
// ActionReceipt
// ============================================================

interface WhatsAppReceiptInput extends WhatsAppCommonInput {
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeActionReceipt(input: WhatsAppReceiptInput): Promise<string> {
  const receiptId = `rcpt-whatsapp-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-whatsapp-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-whatsapp-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-whatsapp-${crypto.randomUUID()}`,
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
    logger.warn("[whatsapp-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
