/**
 * Zoho Mail REST 执行器（OAuth2）—— 对话内执行通道（2026-10-30 UIRR #028）
 *
 * 背景：对话内邮件执行通道此前只有 SMTP 执行器（email-connector.ts），而
 * Zoho Mail 是 OAuth2 REST 型连接器（token 加密存于 ConnectorSetup），没有
 * SMTP 三元组，导致「自检全绿但对话内报未启用执行通道」的口径分裂。
 * 本执行器为能力目录补齐 `zoho-mail.accounts`（只读验连）与 `zoho-mail.send`
 * （发信）两个动作。
 *
 * 2026-10-31（UIRR #029）：凭据装载 / 401 自动刷新 / 回执落库抽取为
 * zoho-connector-shared.ts（与 zoho-crm-connector 共用），本文件保留 Mail
 * 专属的端点推导、响应解析与两个动作实现。
 *
 * 治理边界（AGENTS §3.4/§3.5/§6.6）：
 *   - 调用方（chat-capability-service）负责 L3 审批检查点 + ConnectorLease +
 *     connector.execute 预执行审计；本执行器只做：API 调用、ActionReceipt、
 *     结果审计（zoho_mail.*）。
 *   - 审计 detail 不含任何密文、明文 token、邮件正文与收件人地址（§3.3.1）。
 *
 * 数据中心（DC）推导优先级：
 *   1. env ZOHO_MAIL_API_BASE_URL（显式 Mail API 域名覆盖）
 *   2. ConnectorSetup 持久化的 accountsUrl（上次刷新锚定，防 env 漂移）
 *   3. ConnectorSetup 加密 ZOHO_DC（解密后 mapZohoDcToAccountsUrl 映射）
 *   4. env ZOHO_OAUTH_ACCOUNTS_URL（refreshZohoAccessToken 内部处理）
 *   5. 默认 accounts.zoho.com → mail.zoho.com
 */
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import {
  loadZohoExecutorAuth,
  zohoApiFetch,
  mapZohoApiError,
  storeZohoReceipt,
  type ZohoExecutorAuth,
} from "@/lib/server/connectors/zoho-connector-shared";
import { mapZohoDcToAccountsUrl } from "@/lib/server/connectors/oauth-providers";

export interface ZohoRecipient {
  address: string;
  name?: string;
}

// ============================================================
// 端点推导
// ============================================================

/** accounts 域名 → Mail API 域名（https://accounts.zoho.com.cn → https://mail.zoho.com.cn） */
export function deriveMailApiBase(accountsUrl: string): string {
  if (!accountsUrl.startsWith("https://accounts.")) {
    throw new Error(`无法从 accounts 端点推导 Mail API 域名: ${accountsUrl}`);
  }
  return accountsUrl.replace("://accounts.", "://mail.");
}

/** 从 env 解析显式 Mail API 域名覆盖（未配置返回 null） */
function envMailApiBaseOverride(): string | null {
  const raw = process.env.ZOHO_MAIL_API_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/**
 * 解析 Mail API 域名（见文件头优先级）。
 * @param persistedAccountsUrl 上次刷新持久化到 ConnectorSetup 的 accounts 端点
 * @param decryptedDc 解密后的 ZOHO_DC（COM=国际版 / 其他=中国版），缺省传 null
 */
export function resolveZohoMailApiBase(
  persistedAccountsUrl?: string | null,
  decryptedDc?: string | null,
): string {
  const override = envMailApiBaseOverride();
  if (override) return override;
  if (persistedAccountsUrl) return deriveMailApiBase(persistedAccountsUrl);
  if (decryptedDc) return deriveMailApiBase(mapZohoDcToAccountsUrl(decryptedDc));
  const envAccounts = process.env.ZOHO_OAUTH_ACCOUNTS_URL?.trim();
  if (envAccounts) return deriveMailApiBase(envAccounts.replace(/\/+$/, ""));
  return "https://mail.zoho.com";
}

// ============================================================
// 凭据装载（薄包装：共享层 + Mail API 域名）
// ============================================================

export interface ZohoMailAuthContext extends ZohoExecutorAuth {
  /** Zoho Mail API 域名（如 https://mail.zoho.com / .com.cn） */
  mailApiBase: string;
}

/** 装载 Zoho Mail 执行凭据（解密 access/refresh token + Mail 端点推导） */
export async function loadZohoMailAuth(
  workspaceId: string,
  connectorId: string,
): Promise<ZohoMailAuthContext> {
  const auth = await loadZohoExecutorAuth(workspaceId, connectorId);
  return { ...auth, mailApiBase: resolveZohoMailApiBase(auth.accountsUrlOverride, null) };
}

// ============================================================
// 响应解析
// ============================================================

export interface ZohoMailAccount {
  accountId: string;
  displayName?: string;
  email?: string;
  primary: boolean;
}

/**
 * 从 Zoho /accounts 响应中提取账户数组。
 *
 * Zoho 各数据中心 / API 版本的响应形态不一（2026-10-30 生产实证 raw.data 可能
 * 不是数组）：裸数组 / {data:[...]} / {accounts:[...]} / {data:{accounts:[...]}}。
 * 全部识别不了时返回空数组，由调用方连同响应摘要一起报错。
 */
export function extractZohoAccountArray(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.data)) return obj.data as Array<Record<string, unknown>>;
    if (Array.isArray(obj.accounts)) return obj.accounts as Array<Record<string, unknown>>;
    if (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) {
      const d = obj.data as Record<string, unknown>;
      if (Array.isArray(d.accounts)) return d.accounts as Array<Record<string, unknown>>;
      if (Array.isArray(d.data)) return d.data as Array<Record<string, unknown>>;
    }
  }
  return [];
}

/** Zoho 200 响应体内携带业务错误的识别（code/message 形态 + 嵌套 status:{code,description}） */
export function readZohoBusinessError(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const code = typeof obj.code === "string" ? obj.code : typeof obj.errorCode === "string" ? obj.errorCode : null;
  const message =
    typeof obj.message === "string"
      ? obj.message
      : typeof obj.description === "string"
        ? obj.description
        : null;
  if (code || message) {
    return `Zoho 业务错误${code ? ` ${code}` : ""}${message ? `: ${message}` : ""}`;
  }
  // Zoho Mail /accounts 等端点的 200 包裹形态：{"status":{"code":403,"description":...}}
  const status = obj.status as Record<string, unknown> | undefined;
  if (status && typeof status === "object" && !Array.isArray(status)) {
    const sCode = typeof status.code === "number" || typeof status.code === "string" ? String(status.code) : null;
    const sDesc = typeof status.description === "string" ? status.description : null;
    if (sCode && Number(sCode) >= 400) {
      const more = typeof obj.moreInfo === "string" ? obj.moreInfo : null;
      return `Zoho 业务错误 ${sCode}${sDesc ? `: ${sDesc}` : ""}${more ? `（${more}）` : ""}`;
    }
  }
  return null;
}

// ============================================================
// 动作 1：zoho-mail.accounts（只读验连）
// ============================================================

export interface ZohoMailCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

/** GET /api/accounts —— 列出授权账号（连通性只读验证） */
export async function listZohoMailAccounts(
  input: ZohoMailCommonInput,
): Promise<{ accounts: ZohoMailAccount[] }> {
  const auth = await loadZohoMailAuth(input.workspaceId, input.connectorId);
  const resp = await zohoApiFetch(`${auth.mailApiBase}/api/accounts`, { method: "GET" }, auth);
  const bodyText = await resp.text();
  if (!resp.ok) {
    await storeZohoReceipt({
      ...input,
      outcome: "failure",
      errorCode: `ZOHO_HTTP_${resp.status}`,
      failureReason: mapZohoApiError(resp.status, bodyText),
      compensationStrategy: "Read-only Zoho Mail accounts listing. No compensation required.",
    });
    throw new Error(mapZohoApiError(resp.status, bodyText));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bodyText) as unknown;
  } catch {
    throw new Error(`Zoho Mail API 返回非 JSON 响应（HTTP ${resp.status}）: ${bodyText.slice(0, 200)}`);
  }
  const list = extractZohoAccountArray(raw);
  const accounts = list
    .map((a) => ({
      accountId: String(a.account_id ?? a.accountId ?? ""),
      displayName:
        typeof a.display_name === "string"
          ? a.display_name
          : typeof a.displayName === "string"
            ? a.displayName
            : undefined,
      email:
        typeof a.email === "string"
          ? a.email
          : typeof a.emailAddribute === "string"
            ? a.emailAddribute
            : typeof a.primaryEmail === "string"
              ? a.primaryEmail
              : undefined,
      primary: Boolean(a.primary),
    }))
    .filter((a) => a.accountId.length > 0);
  if (accounts.length === 0) {
    // 200 但形态未识别 / 业务错误 / 真空列表：带响应摘要抛出（摘要为账户元数据，不含密钥）
    const hint = readZohoBusinessError(raw) ?? bodyText.slice(0, 300);
    await storeZohoReceipt({
      ...input,
      outcome: "failure",
      errorCode: "ZOHO_ACCOUNTS_UNRECOGNIZED",
      failureReason: hint.slice(0, 200),
      compensationStrategy: "Read-only listing returned no usable account data. No compensation required.",
    });
    throw new Error(
      `Zoho Mail 账户列表为空或响应形态未识别（HTTP ${resp.status}）。该授权账号可能未开通 Mail 服务或数据中心不匹配。响应摘要: ${hint}`,
    );
  }
  await storeZohoReceipt({
    ...input,
    outcome: "success",
    response: { accountCount: accounts.length },
    compensationStrategy:
      "This action performed a read-only Zoho Mail accounts listing. No compensation required (read-only).",
  });
  return { accounts };
}

// ============================================================
// 动作 2：zoho-mail.send（L3 写操作，审批/租约由调用方完成）
// ============================================================

export interface ZohoMailSendInput extends ZohoMailCommonInput {
  to: ZohoRecipient[];
  cc?: ZohoRecipient[];
  bcc?: ZohoRecipient[];
  subject: string;
  bodyHtml: string;
  /** 缺省取 Zoho 主账户邮箱 */
  from?: string;
  /** 缺省自动选择主账户 */
  accountId?: string;
  actor?: string;
}

export interface ZohoMailSendResult {
  receiptId: string;
  accountId: string;
  fromAddress: string;
  recipientCount: number;
  messageId?: string;
  latencyMs: number;
}

function assertRecipients(list: ZohoRecipient[] | undefined, label: string): ZohoRecipient[] {
  const cleaned = (list ?? []).filter((r) => r.address && r.address.includes("@"));
  if (list && list.length > 0 && cleaned.length === 0) {
    throw new Error(`${label} 收件人格式无效（缺少合法邮箱地址）`);
  }
  return cleaned;
}

/** 选择发信账户：显式 accountId > 发件人邮箱匹配 > primary > 首个 */
async function pickZohoAccount(
  auth: ZohoMailAuthContext,
  accountId?: string,
  fromAddress?: string,
): Promise<ZohoMailAccount> {
  const { accounts } = await listZohoMailAccounts({
    workspaceId: auth.workspaceId,
    connectorId: auth.connectorId,
  });
  if (accountId) {
    const hit = accounts.find((a) => a.accountId === accountId);
    if (!hit) throw new Error(`指定的 accountId 不存在或不可用: ${accountId}`);
    return hit;
  }
  if (fromAddress) {
    const hit = accounts.find((a) => a.email?.toLowerCase() === fromAddress.toLowerCase());
    if (hit) return hit;
  }
  return accounts.find((a) => a.primary) ?? accounts[0]!;
}

/**
 * 通过 Zoho Mail API v1 发送 HTML 邮件。
 * POST {mailApiBase}/api/accounts/{accountId}/messages
 */
export async function sendZohoMail(input: ZohoMailSendInput): Promise<ZohoMailSendResult> {
  const startedAt = Date.now();
  const to = assertRecipients(input.to, "to");
  if (to.length === 0) throw new Error("email 发送缺少有效收件人 to");
  if (!input.subject?.trim()) throw new Error("email 发送缺少 subject");
  if (!input.bodyHtml?.trim()) throw new Error("email 发送缺少正文 bodyHtml");
  const cc = assertRecipients(input.cc, "cc");
  const bcc = assertRecipients(input.bcc, "bcc");

  const auth = await loadZohoMailAuth(input.workspaceId, input.connectorId);
  const account = await pickZohoAccount(auth, input.accountId, input.from);
  const fromAddress = input.from?.trim() || account.email || "";
  if (!fromAddress) {
    throw new Error("无法确定发件人地址：Zoho 账户未返回 email，请在 params.from 显式指定");
  }

  const payload: Record<string, unknown> = {
    fromAddress,
    to: to.map((r) => (r.name ? { address: r.address, name: r.name } : { address: r.address })),
    subject: input.subject.trim(),
    content: input.bodyHtml,
    mailFormat: "html",
  };
  if (cc.length > 0) payload.cc = cc.map((r) => ({ address: r.address, ...(r.name ? { name: r.name } : {}) }));
  if (bcc.length > 0) payload.bcc = bcc.map((r) => ({ address: r.address, ...(r.name ? { name: r.name } : {}) }));

  try {
    const resp = await zohoApiFetch(
      `${auth.mailApiBase}/api/accounts/${encodeURIComponent(account.accountId)}/messages`,
      { method: "POST", body: JSON.stringify(payload) },
      auth,
    );
    const bodyText = await resp.text();
    if (!resp.ok) {
      const message = mapZohoApiError(resp.status, bodyText);
      const receiptId = await storeZohoReceipt({
        workspaceId: input.workspaceId,
        connectorId: input.connectorId,
        lease: input.lease,
        idempotencyKey: input.idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        outcome: "failure",
        errorCode: `ZOHO_HTTP_${resp.status}`,
        failureReason: message,
        // 邮件一旦发出不可撤回；失败未产生外部副作用，重试使用新幂等键
        compensationStrategy:
          "Email send failed before acceptance by Zoho. No external side effect; retries use a fresh idempotency key.",
      });
      void writeAuditLog({
        actor: input.actor ?? "system",
        action: AuditAction.ZOHO_MAIL_FAILED,
        targetType: "connector",
        targetId: input.connectorId,
        riskLevel: "high",
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        detail: `Zoho Mail 发信失败（HTTP ${resp.status}；收件人 ${to.length} 个；receipt ${receiptId}）`,
        contextSnapshot: { action: "zoho-mail.send", accountId: account.accountId },
      }).catch(() => {});
      throw new ZohoMailApiError(message);
    }

    // Zoho 成功响应形态不统一（{status:"ok"} / {data:{messageId}} 等），宽松解析
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      // 非 JSON 成功响应（偶发 text/plain），按成功处理
    }
    const data = parsed.data as Record<string, unknown> | undefined;
    const messageId =
      typeof parsed.messageId === "string"
        ? parsed.messageId
        : typeof data?.messageId === "string"
          ? data.messageId
          : undefined;

    const receiptId = await storeZohoReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "success",
      response: {
        accountId: account.accountId,
        recipientCount: to.length + cc.length + bcc.length,
        hasCc: cc.length > 0,
        hasBcc: bcc.length > 0,
        messageId,
      },
      // 不可逆外发动作：无补偿策略，声明为不可撤回
      compensationStrategy:
        "Email once accepted by Zoho cannot be recalled. Failures before acceptance have no side effect.",
    });

    // §3.3.1 隐私防泄漏：审计不落正文/主题/收件人地址，仅计数与 ID
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.ZOHO_MAIL_SENT,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `Zoho Mail 发信成功（收件人 ${to.length} 个，抄送/密送 ${cc.length + bcc.length} 个；receipt ${receiptId}）`,
      contextSnapshot: { action: "zoho-mail.send", accountId: account.accountId, messageId },
    }).catch(() => {});

    return {
      receiptId,
      accountId: account.accountId,
      fromAddress,
      recipientCount: to.length,
      messageId,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    // 非 HTTP 错误（网络/刷新失败等）也补失败回执，保证执行轨迹完整；
    // ZohoMailApiError 的失败回执与审计已在 !ok 分支完成，跳过避免重复落账
    if (!(err instanceof ZohoMailApiError)) {
      await storeZohoReceipt({
        workspaceId: input.workspaceId,
        connectorId: input.connectorId,
        lease: input.lease,
        idempotencyKey: input.idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        outcome: "failure",
        errorCode: "ZOHO_REQUEST_FAILED",
        failureReason: err instanceof Error ? err.message : String(err),
        compensationStrategy:
          "Request failed before reaching Zoho. No external side effect; retries use a fresh idempotency key.",
      }).catch(() => {});
    }
    throw err;
  }
}

/**
 * 已完成失败回执 + 失败审计的 HTTP 错误——外层 catch 据此跳过重复落账。
 */
class ZohoMailApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZohoMailApiError";
  }
}
