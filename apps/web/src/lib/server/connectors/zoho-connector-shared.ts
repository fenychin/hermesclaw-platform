/**
 * Zoho 执行器共享层（2026-10-31 UIRR #029，自 #028 zoho-mail-connector 抽出）
 *
 * Zoho Mail / CRM（后续其他 Zoho 系连接器）共用同一 OAuth 凭据体系：
 *   - ConnectorSetup 加密凭据（accessToken/refreshToken/用户级 Client 凭据/ZOHO_DC）
 *   - 401 自动刷新重试链 + 合并持久化（保留 Client 凭据等其他键）
 *   - ActionReceipt 落库（§3.4 全字段契约）
 * 各执行器只实现自己的 API 域名推导 + 端点 + 响应解析。
 *
 * 治理边界与 #028 一致：调用方负责 L3 审批 + ConnectorLease + connector.execute
 * 预执行审计；本层只做 token 生命周期与回执，审计 detail 不含任何密钥值。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { refreshZohoAccessToken } from "@/lib/server/connectors/zoho-oauth";
import { mapZohoDcToAccountsUrl } from "@/lib/server/connectors/oauth-providers";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

/** Zoho API 单次调用超时 */
export const ZOHO_API_TIMEOUT_MS = 15_000;

export interface ZohoExecutorAuth {
  /** ConnectorSetup.encryptedCredentials 原始 JSON（刷新写回时合并保留） */
  creds: Record<string, string>;
  accessToken: string;
  refreshToken: string | null;
  /** 刷新端点 override：持久化 accountsUrl / 加密 ZOHO_DC 解密映射（可为 null 走 env/default） */
  accountsUrlOverride: string | null;
  /** 解密后的 ZOHO_DC（COM=国际版 / 其他=中国版），供各执行器推导自己的 API 域名 */
  dc: string | null;
  /** 用户级 Client 凭据（OAuth 回调整写后通常为空，回退服务端 env） */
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

/**
 * 装载 Zoho 执行凭据（解密 access/refresh token + 数据中心锚定）。
 * 数据中心优先级：持久化 accountsUrl > 加密 ZOHO_DC 解密映射 > null（走 env/default）。
 */
export async function loadZohoExecutorAuth(
  workspaceId: string,
  connectorId: string,
): Promise<ZohoExecutorAuth> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  if (!setup?.encryptedCredentials) {
    throw new Error("尚未完成 OAuth 授权（缺少加密凭据），请先在连接器页完成 Zoho 授权");
  }
  let creds: Record<string, string>;
  try {
    creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
  } catch {
    throw new Error("连接器凭据数据异常（非 JSON），请回到连接器页重新授权");
  }
  if (!creds.accessToken) {
    throw new Error("连接器凭据缺少 access_token，请回到连接器页重新授权");
  }
  const accessToken = await decryptCredential(creds.accessToken);
  const refreshToken = creds.refreshToken
    ? (await decryptOrEmpty(creds.refreshToken)) || null
    : null;

  let accountsUrlOverride: string | null = null;
  let dc: string | null = null;
  if (typeof creds.accountsUrl === "string" && creds.accountsUrl.startsWith("https://")) {
    accountsUrlOverride = creds.accountsUrl;
  } else {
    dc = (await decryptOrEmpty(creds.ZOHO_DC)) || null;
    if (dc) accountsUrlOverride = mapZohoDcToAccountsUrl(dc);
  }

  // 用户级 Client 凭据：Mail/CRM 模板键名不同（ZOHO_MAIL_* / ZOHO_CRM_*），两者都试
  // （同一 Zoho Client 实践中两连接器共用一套 Client 凭据，任一存在即可用于刷新）
  const clientId =
    (await decryptOrEmpty(creds.ZOHO_MAIL_CLIENT_ID)) ||
    (await decryptOrEmpty(creds.ZOHO_CRM_CLIENT_ID)) ||
    null;
  const clientSecret =
    (await decryptOrEmpty(creds.ZOHO_MAIL_CLIENT_SECRET)) ||
    (await decryptOrEmpty(creds.ZOHO_CRM_CLIENT_SECRET)) ||
    null;

  return {
    creds,
    accessToken,
    refreshToken,
    accountsUrlOverride,
    dc,
    clientId,
    clientSecret,
    workspaceId,
    connectorId,
  };
}

/**
 * 刷新 access_token 并【合并】写回 ConnectorSetup（保留 Client 凭据等其他键），
 * 持久化本次锚定的 accounts 端点，写入 zoho.token.refreshed 审计（不含任何密钥值）。
 */
async function persistRefreshedToken(
  auth: ZohoExecutorAuth,
  tokenInfo: Awaited<ReturnType<typeof refreshZohoAccessToken>>,
  resolvedAccountsUrl: string,
): Promise<void> {
  const next: Record<string, unknown> = {
    ...auth.creds,
    accessToken: await encryptCredential(tokenInfo.accessToken),
    accountsUrl: resolvedAccountsUrl,
  };
  if (tokenInfo.refreshToken && tokenInfo.refreshToken !== auth.refreshToken) {
    next.refreshToken = await encryptCredential(tokenInfo.refreshToken);
  }
  await prisma.connectorSetup.updateMany({
    where: { workspaceId: auth.workspaceId, connectorId: auth.connectorId },
    data: { encryptedCredentials: JSON.stringify(next), updatedAt: new Date() },
  });
  void writeAuditLog({
    actor: "system",
    action: AuditAction.ZOHO_TOKEN_REFRESHED,
    targetType: "connector",
    targetId: auth.connectorId,
    riskLevel: "medium",
    workspaceId: auth.workspaceId,
    detail: "access_token 已自动刷新（凭据加密更新；本条审计不含任何密钥值）",
  }).catch(() => {});
}

/**
 * 带 401 自动刷新重试的 Zoho API 调用：
 * 首选现有 access_token；401 且持有 refresh_token 时刷新一次、合并持久化后重试。
 */
export async function zohoApiFetch(
  url: string,
  init: { method: "GET" | "POST"; body?: string },
  auth: ZohoExecutorAuth,
): Promise<Response> {
  const doFetch = (token: string) =>
    fetch(url, {
      method: init.method,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Zoho-oauthtoken ${token}`,
      },
      body: init.body,
      signal: AbortSignal.timeout(ZOHO_API_TIMEOUT_MS),
    });

  let resp = await doFetch(auth.accessToken);
  if (resp.status === 401 && auth.refreshToken) {
    logger.info("zoho.access_token 过期，尝试自动刷新", {
      connectorId: auth.connectorId,
    });
    let tokenInfo: Awaited<ReturnType<typeof refreshZohoAccessToken>>;
    try {
      tokenInfo = await refreshZohoAccessToken(auth.refreshToken, {
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        accountsUrlOverride: auth.accountsUrlOverride,
      });
    } catch (err) {
      // 刷新失败（refresh_token 失效 / Client 凭据缺失 / 端点不通）→ 给出可读指引
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Zoho 凭证自动刷新失败（${reason}）；请回到连接器页重新完成授权`);
    }
    // 刷新端点与各执行器 API 域名同锚：持久化本次实际使用的 accounts 端点
    // （优先级与 getZohoOAuthConfigWithOverride 一致；|| 处理空串 env，防止空值落库）
    const resolvedAccountsUrl =
      auth.accountsUrlOverride ||
      process.env.ZOHO_OAUTH_ACCOUNTS_URL?.trim() ||
      "https://accounts.zoho.com";
    auth.accessToken = tokenInfo.accessToken;
    await persistRefreshedToken(auth, tokenInfo, resolvedAccountsUrl.replace(/\/+$/, ""));
    resp = await doFetch(auth.accessToken);
  }
  return resp;
}

/** Zoho API 错误 → 用户可读信息（不暴露内部路径/环境变量名） */
export function mapZohoApiError(status: number, bodyText: string): string {
  const snippet = bodyText.slice(0, 200);
  if (status === 401) return "Zoho 凭证已失效且自动刷新未成功，请回到连接器页重新完成授权";
  if (status === 403) return "Zoho 返回权限不足：请确认授权 scope 覆盖该动作所需的 Zoho 模块权限";
  if (status === 404) return "Zoho 端点或资源不存在：请确认账户服务已开通与数据中心配置";
  if (status === 429) return "Zoho 接口限流，请稍后重试";
  return `Zoho API 错误 HTTP ${status}: ${snippet}`;
}

export interface ZohoReceiptInput {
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

/** 回执写入失败只告警不阻断主链路（与 github-connector 同范式） */
export async function storeZohoReceipt(input: ZohoReceiptInput): Promise<string> {
  const receiptId = `rcpt-zoho-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-zoho-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-zoho-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-zoho-${crypto.randomUUID()}`,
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
    logger.warn("[zoho-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
