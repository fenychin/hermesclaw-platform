/**
 * Alibaba 国际站开放平台执行器 —— 对话内执行通道（2026-10-31 UIRR #030）
 *
 * 一键化程度说明（平台最低限度）：Alibaba 国际站开放平台无第三方代授权通道，
 * 「一键」的边界 = 用户在连接器配置页一次性填 3 个字段（App Key / App Secret /
 * AccessToken，全部加密存储），此后所有调用自动签名、终身免填。
 *
 * 动作：`alibaba-rfq.call`（签名网关通用调用，params: { api, apiParams?, version? }）。
 * 刻意不虚构具体 RFQ API 名——调用的 API 名以用户开放平台控制台已订阅的为准
 * （如 alibaba.intl.rfq.* 系列），由模型按用户指示传入。首次真实凭据联调时，
 * 网关路径/签名细节如与目标环境有出入，以官方文档为准微调本文件（已在
 * UIRR #030 决策档案声明）。
 *
 * 签名协议（gw.api.alibaba.com 网关风格）：全部请求参数按 key ASCII 升序拼接
 * key+value，末尾拼接 appSecret，MD5 摘要转大写十六进制作为 sign 参数。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const ALIBABA_API_TIMEOUT_MS = 20_000;

function gatewayBase(): string {
  const raw = process.env.ALIBABA_API_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : "https://gw.api.alibaba.com/openapi";
}

export interface AlibabaRfqAuthContext {
  appKey: string;
  appSecret: string;
  accessToken: string;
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

/** 装载凭据：ConnectorSetup 加密区（appKey/appSecret/accessToken）> process.env */
export async function loadAlibabaRfqAuth(
  workspaceId: string,
  connectorId: string,
): Promise<AlibabaRfqAuthContext> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  let appKey = "";
  let appSecret = "";
  let accessToken = "";
  if (setup?.encryptedCredentials) {
    try {
      const creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
      appKey = (await decryptOrEmpty(creds.ALIBABA_APP_KEY)) || (await decryptOrEmpty(creds.appKey));
      appSecret =
        (await decryptOrEmpty(creds.ALIBABA_APP_SECRET)) || (await decryptOrEmpty(creds.appSecret));
      accessToken =
        (await decryptOrEmpty(creds.ALIBABA_ACCESS_TOKEN)) ||
        (await decryptOrEmpty(creds.accessToken));
    } catch {
      /* 凭据格式异常走 env 回退 */
    }
  }
  appKey = appKey || process.env.ALIBABA_APP_KEY?.trim() || "";
  appSecret = appSecret || process.env.ALIBABA_APP_SECRET?.trim() || "";
  accessToken = accessToken || process.env.ALIBABA_ACCESS_TOKEN?.trim() || "";
  if (!appKey || !appSecret || !accessToken) {
    throw new Error(
      "尚未配置 Alibaba 开放平台凭据：请在连接器配置页一次性填入 App Key / App Secret / AccessToken（3 个字段，加密存储后终身免填）",
    );
  }
  return { appKey, appSecret, accessToken, workspaceId, connectorId };
}

/**
 * 构造签名请求参数（纯函数，供单测锁定）。
 * 按 key ASCII 升序拼接 key+value，末尾拼接 appSecret，MD5 → 大写 hex。
 */
export function buildSignedParams(
  input: {
    appKey: string;
    appSecret: string;
    accessToken: string;
    api: string;
    version?: string;
    apiParams?: Record<string, string>;
  },
  timestampMs: number,
): Record<string, string> {
  const params: Record<string, string> = {
    api: input.api,
    app_key: input.appKey,
    access_token: input.accessToken,
    timestamp: String(timestampMs),
    format: "json",
    v: input.version ?? "2.0",
    sign_method: "md5",
    ...(input.apiParams ?? {}),
  };
  const sorted = Object.keys(params).sort();
  const concatenated = sorted.map((k) => `${k}${params[k]}`).join("") + input.appSecret;
  const sign = crypto.createHash("md5").update(concatenated, "utf-8").digest("hex").toUpperCase();
  return { ...params, sign };
}

/** 网关调用错误 → 用户可读信息 */
function mapAlibabaApiError(status: number, bodyText: string): string {
  let detail = bodyText.slice(0, 250);
  try {
    const raw = JSON.parse(bodyText) as { error_code?: string; error_message?: string; error_msg?: string };
    if (raw.error_message || raw.error_msg) {
      detail = `${raw.error_code ?? ""} ${raw.error_message ?? raw.error_msg}`.trim();
    }
  } catch {
    /* 保留原文 */
  }
  if (status === 401 || status === 403) {
    return `Alibaba 开放平台鉴权失败：请确认 AccessToken 有效且已订阅目标 API（${detail}）`;
  }
  return `Alibaba 网关错误 HTTP ${status}: ${detail}`;
}

// ============================================================
// 动作：alibaba-rfq.call（签名网关通用调用）
// ============================================================

export interface AlibabaRfqCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface AlibabaRfqCallInput extends AlibabaRfqCommonInput {
  /** 开放平台 API 名（以用户控制台已订阅为准，如 alibaba.intl.rfq.* 系列） */
  api: string;
  version?: string;
  apiParams?: Record<string, string>;
}

/**
 * POST {gateway} —— 签名网关通用调用（form-urlencoded），原样返回网关 JSON。
 */
export async function callAlibabaRfqApi(
  input: AlibabaRfqCallInput,
): Promise<{ api: string; response: unknown }> {
  const api = input.api?.trim();
  if (!api) throw new Error("alibaba-rfq.call 缺少 params.api（开放平台 API 名，以控制台已订阅为准）");

  const auth = await loadAlibabaRfqAuth(input.workspaceId, input.connectorId);
  const signed = buildSignedParams(
    {
      appKey: auth.appKey,
      appSecret: auth.appSecret,
      accessToken: auth.accessToken,
      api,
      version: input.version,
      apiParams: input.apiParams,
    },
    Date.now(),
  );

  let resp: Response;
  try {
    resp = await fetch(gatewayBase(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(signed).toString(),
      signal: AbortSignal.timeout(ALIBABA_API_TIMEOUT_MS),
    });
  } catch (err) {
    await storeAlibabaReceipt({
      ...input,
      api,
      outcome: "failure",
      errorCode: "ALIBABA_REQUEST_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Read-only gateway call failed before reaching Alibaba. No side effect.",
    });
    throw err;
  }
  const bodyText = await resp.text();
  if (!resp.ok) {
    const message = mapAlibabaApiError(resp.status, bodyText);
    await storeAlibabaReceipt({
      ...input,
      api,
      outcome: "failure",
      errorCode: `ALIBABA_HTTP_${resp.status}`,
      failureReason: message,
      compensationStrategy: "Read-only gateway call rejected. No external side effect.",
    });
    throw new Error(message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText) as unknown;
  } catch {
    throw new Error(`Alibaba 网关返回非 JSON 响应: ${bodyText.slice(0, 200)}`);
  }
  await storeAlibabaReceipt({
    ...input,
    api,
    outcome: "success",
    response: { api, responseBytes: bodyText.length },
    compensationStrategy:
      "This action performed a read-only signed gateway call. No compensation required (read-only).",
  });
  return { api, response: parsed };
}

/** 网关响应业务错误识别（error_code / error_message 形态） */
export function readAlibabaBusinessError(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const code = typeof obj.error_code === "string" ? obj.error_code : null;
  const message =
    typeof obj.error_message === "string"
      ? obj.error_message
      : typeof obj.error_msg === "string"
        ? obj.error_msg
        : null;
  if (!code && !message) return null;
  return `Alibaba 业务错误${code ? ` ${code}` : ""}${message ? `: ${message}` : ""}`;
}

// ============================================================
// ActionReceipt
// ============================================================

interface AlibabaReceiptInput extends AlibabaRfqCommonInput {
  api: string;
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeAlibabaReceipt(input: AlibabaReceiptInput): Promise<string> {
  const receiptId = `rcpt-alibaba-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-alibaba-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-alibaba-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-alibaba-${crypto.randomUUID()}`,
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
    logger.warn("[alibaba-rfq-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
