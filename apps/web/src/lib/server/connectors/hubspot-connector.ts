/**
 * HubSpot REST 执行器（OAuth2）—— 对话内执行通道（2026-10-31 UIRR #030）
 *
 * 与 Zoho 系不同点：无数据中心、Bearer 头、access_token 30 分钟过期（必须有
 * refresh 链）。一键授权复用既有 hubspot provider（#027 批次）——用户点「跳转
 * 授权」即完成，本执行器只补对话内执行通道。
 *
 * 动作：`hubspot.contacts`（只读验连，拉 3 个联系人摘要）。
 * 凭据优先级：ConnectorSetup 加密 accessToken/refreshToken（OAuth 回调写入）
 *   > 加密 privateAppToken（手动填 Private App Token，无刷新流）。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import { refreshHubSpotAccessToken } from "@/lib/server/connectors/hubspot-oauth";

const HUBSPOT_API_BASE = "https://api.hubapi.com";
const HUBSPOT_API_TIMEOUT_MS = 15_000;

export interface HubSpotAuthContext {
  accessToken: string;
  refreshToken: string | null;
  /** Private App Token（手动填凭据路径，永不过期、无刷新流） */
  privateAppToken: string | null;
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

/** 装载 HubSpot 执行凭据（ConnectorSetup 加密区，含 Private App Token 兼容） */
export async function loadHubSpotAuth(
  workspaceId: string,
  connectorId: string,
): Promise<HubSpotAuthContext> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  if (!setup?.encryptedCredentials) {
    throw new Error("尚未完成 HubSpot 授权：请在连接器页点「跳转授权」一键完成（或填 Private App Token）");
  }
  let creds: Record<string, string>;
  try {
    creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
  } catch {
    throw new Error("HubSpot 连接器凭据数据异常，请重新授权");
  }
  const accessToken = (await decryptOrEmpty(creds.accessToken)) || null;
  const privateAppToken = (await decryptOrEmpty(creds.privateAppToken)) || null;
  if (!accessToken && !privateAppToken) {
    throw new Error("HubSpot 凭据缺少 access_token / privateAppToken，请回到连接器页重新授权");
  }
  return {
    accessToken: accessToken ?? "",
    refreshToken: creds.refreshToken ? (await decryptOrEmpty(creds.refreshToken)) || null : null,
    privateAppToken,
    clientId: (await decryptOrEmpty(creds.HUBSPOT_CLIENT_ID)) || null,
    clientSecret: (await decryptOrEmpty(creds.HUBSPOT_CLIENT_SECRET)) || null,
    workspaceId,
    connectorId,
  };
}

/**
 * 带 401 自动刷新重试的 HubSpot API 调用（Bearer 头）。
 * OAuth token 30 分钟过期；Private App Token 不走刷新。
 */
async function hubspotApiFetch(
  url: string,
  init: { method: "GET" | "POST"; body?: string },
  auth: HubSpotAuthContext,
): Promise<Response> {
  const doFetch = (token: string) =>
    fetch(url, {
      method: init.method,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: init.body,
      signal: AbortSignal.timeout(HUBSPOT_API_TIMEOUT_MS),
    });

  let resp = await doFetch(auth.privateAppToken ?? auth.accessToken);
  if (resp.status === 401 && auth.refreshToken) {
    logger.info("hubspot.access_token 过期，尝试自动刷新", { connectorId: auth.connectorId });
    let tokenInfo: Awaited<ReturnType<typeof refreshHubSpotAccessToken>>;
    try {
      tokenInfo = await refreshHubSpotAccessToken(auth.refreshToken, {
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
      });
    } catch (err) {
      throw new Error(
        `HubSpot 凭证自动刷新失败（${err instanceof Error ? err.message : String(err)}）；请回到连接器页重新完成授权`,
      );
    }
    // 合并写回（保留 Client 凭据等其他键）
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

/** HubSpot API 错误 → 用户可读信息 */
function mapHubSpotApiError(status: number, bodyText: string): string {
  if (status === 401) return "HubSpot 凭证已失效且自动刷新未成功，请回到连接器页重新完成授权";
  if (status === 403) return "HubSpot 返回权限不足：请确认授权 scope 含 crm.objects.contacts.read";
  if (status === 429) return "HubSpot 接口限流，请稍后重试";
  return `HubSpot API 错误 HTTP ${status}: ${bodyText.slice(0, 200)}`;
}

// ============================================================
// 动作：hubspot.contacts（只读验连）
// ============================================================

export interface HubSpotCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface HubSpotContactSummary {
  id: string;
  email?: string;
  name?: string;
}

/**
 * GET /crm/v3/objects/contacts?limit=3 —— 拉取联系人摘要（连通性只读验证）。
 * scope 对应：模板默认 scope 的 crm.objects.contacts.read。
 */
export async function listHubSpotContacts(
  input: HubSpotCommonInput,
): Promise<{ total: number; contacts: HubSpotContactSummary[] }> {
  const auth = await loadHubSpotAuth(input.workspaceId, input.connectorId);
  const resp = await hubspotApiFetch(
    `${HUBSPOT_API_BASE}/crm/v3/objects/contacts?limit=3&properties=email,firstname,lastname`,
    { method: "GET" },
    auth,
  );
  const bodyText = await resp.text();
  if (!resp.ok) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: `HUBSPOT_HTTP_${resp.status}`,
      failureReason: mapHubSpotApiError(resp.status, bodyText),
      compensationStrategy: "Read-only HubSpot contacts listing. No compensation required.",
    });
    throw new Error(mapHubSpotApiError(resp.status, bodyText));
  }
  let raw: { total?: number; results?: Array<Record<string, unknown>> };
  try {
    raw = JSON.parse(bodyText) as { total?: number; results?: Array<Record<string, unknown>> };
  } catch {
    throw new Error(`HubSpot API 返回非 JSON 响应（HTTP ${resp.status}）: ${bodyText.slice(0, 200)}`);
  }
  const contacts = (raw.results ?? [])
    .map((r) => {
      const props = (r.properties ?? {}) as Record<string, unknown>;
      const first = typeof props.firstname === "string" ? props.firstname : "";
      const last = typeof props.lastname === "string" ? props.lastname : "";
      return {
        id: String(r.id ?? ""),
        email: typeof props.email === "string" ? props.email : undefined,
        name: [first, last].filter(Boolean).join(" ") || undefined,
      };
    })
    .filter((c) => c.id.length > 0);
  await storeActionReceipt({
    ...input,
    outcome: "success",
    response: { contactCount: contacts.length },
    compensationStrategy:
      "This action performed a read-only HubSpot contacts listing. No compensation required (read-only).",
  });
  return { total: typeof raw.total === "number" ? raw.total : contacts.length, contacts };
}

// ============================================================
// ActionReceipt（与 github-connector 同款封装）
// ============================================================

interface HubSpotReceiptInput extends HubSpotCommonInput {
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeActionReceipt(input: HubSpotReceiptInput): Promise<string> {
  const receiptId = `rcpt-hubspot-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-hubspot-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-hubspot-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-hubspot-${crypto.randomUUID()}`,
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
    logger.warn("[hubspot-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
