/**
 * 自定义 API 通用执行器 —— 行业包 API Key 型 stub 的对话内通道（2026-10-31 UIRR #032）
 *
 * 覆盖 7 个 kind（企业自建/服务商 API，端点与密钥均由 env/连接器表单配置）：
 *   - logistics            Flexport 物流（FLEXPORT_BASE_URL + FLEXPORT_API_KEY）
 *   - customs-data         海关关税（CUSTOMS_API_BASE_URL + CUSTOMS_API_KEY）
 *   - customs-analytics    海关分析（CUSTOMS_ANALYTICS_BASE_URL + CUSTOMS_ANALYTICS_API_KEY）
 *   - price-engine         报价引擎（PRICE_ENGINE_BASE_URL + PRICE_ENGINE_API_KEY）
 *   - doc-ai               合同解析（DOC_AI_BASE_URL + DOC_AI_API_KEY）
 *   - crm-gateway          CRM 网关 webhook（OPENCLAW_GATEWAY_BASE_URL + CRM_WEBHOOK_SECRET）
 *   - email-gateway        邮件网关（OPENCLAW_GATEWAY_BASE_URL + EMAIL_API_KEY）
 *
 * 设计原则（同 #030 alibaba-rfq.call）：**不虚构供应商 API 路径**——动作只有
 * `verify`（端点可达性 + 鉴权判定）与 `call`（对配置端点的通用调用，path/method/
 * payload 由模型按用户后端文档传入）。凭据优先级：ConnectorSetup 加密区 > env。
 * 端点未配置时报可读错误（诚实口径），不伪造连通。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const CALL_TIMEOUT_MS = 20_000;

/**
 * 自定义 API 族连接器 slug（connectorId 尾段）。setup 路由据此要求 ADMIN——
 * base URL 决定「平台向哪里发数据」，必须管理员审批级配置（SSRF 防线，#032 自审）。
 */
export const CUSTOM_API_CONNECTOR_SLUGS = [
  "conn-logistics-tracker",
  "conn-customs-data",
  "conn-customs-analytics",
  "conn-price-calculator",
  "conn-contract-parser",
  "conn-crm",
  "conn-email",
] as const;

/** 云元数据端点（SSRF 最高危目标）——即使 ADMIN 配置也不允许指向这些地址 */
const METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "metadata.azure.com",
  "metadata.goog",
]);

/** 自定义 API 连接器识别：connectorId 尾段（去 workspace 前缀）命中 slug 表 */
export function isCustomApiConnector(connectorId: string): boolean {
  const tail = connectorId.includes(":") ? connectorId.split(":").pop()! : connectorId;
  return (CUSTOM_API_CONNECTOR_SLUGS as readonly string[]).includes(tail);
}

/** 校验 base URL 主机不为云元数据端点（SSRF 防线） */
function assertNotMetadataHost(baseUrl: string): void {
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new Error(`自定义 API 端点无效（非合法 URL）: ${baseUrl.slice(0, 120)}`);
  }
  if (METADATA_HOSTS.has(host)) {
    throw new Error(`自定义 API 端点禁止指向云元数据服务（${host}）`);
  }
}

/** 头部/路径注入防线：拒绝控制字符与空白（CRLF 注入） */
function assertNoControlChars(value: string, label: string): void {
  if (/[\r\n\x00-\x1f\x7f]/.test(value) || /\s/.test(value)) {
    throw new Error(`${label} 含有非法字符（空格/控制字符）`);
  }
}

export type CustomApiKind =
  | "logistics"
  | "customs-data"
  | "customs-analytics"
  | "price-engine"
  | "doc-ai"
  | "crm-gateway"
  | "email-gateway";

export interface CustomApiDescriptor {
  baseEnvVar: string;
  /** 鉴权凭据键（ConnectorSetup 加密键名与 env 名一致；按序取第一个非空值） */
  authEnvKeys: string[];
  authStyle: "bearer" | "x-api-key" | "secret-header";
  label: string;
}

export const CUSTOM_API_KINDS: Record<CustomApiKind, CustomApiDescriptor> = {
  logistics: {
    baseEnvVar: "FLEXPORT_BASE_URL",
    authEnvKeys: ["FLEXPORT_API_KEY"],
    authStyle: "bearer",
    label: "Flexport 物流",
  },
  "customs-data": {
    baseEnvVar: "CUSTOMS_API_BASE_URL",
    authEnvKeys: ["CUSTOMS_API_KEY"],
    authStyle: "bearer",
    label: "海关关税",
  },
  "customs-analytics": {
    baseEnvVar: "CUSTOMS_ANALYTICS_BASE_URL",
    authEnvKeys: ["CUSTOMS_ANALYTICS_API_KEY"],
    authStyle: "bearer",
    label: "海关分析",
  },
  "price-engine": {
    baseEnvVar: "PRICE_ENGINE_BASE_URL",
    authEnvKeys: ["PRICE_ENGINE_API_KEY"],
    authStyle: "bearer",
    label: "报价引擎",
  },
  "doc-ai": {
    baseEnvVar: "DOC_AI_BASE_URL",
    authEnvKeys: ["DOC_AI_API_KEY"],
    authStyle: "bearer",
    label: "合同解析",
  },
  "crm-gateway": {
    baseEnvVar: "OPENCLAW_GATEWAY_BASE_URL",
    authEnvKeys: ["CRM_WEBHOOK_SECRET"],
    authStyle: "secret-header",
    label: "CRM 网关",
  },
  "email-gateway": {
    baseEnvVar: "OPENCLAW_GATEWAY_BASE_URL",
    authEnvKeys: ["EMAIL_API_KEY"],
    authStyle: "x-api-key",
    label: "邮件网关",
  },
};

export interface CustomApiAuthContext {
  baseUrl: string;
  authKey: string;
  descriptor: CustomApiDescriptor;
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

/** 凭据装载：ConnectorSetup 加密区（键名 = env 名）> process.env */
export async function loadCustomApiAuth(
  kind: CustomApiKind,
  workspaceId: string,
  connectorId: string,
): Promise<CustomApiAuthContext> {
  const descriptor = CUSTOM_API_KINDS[kind];
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  let creds: Record<string, string> = {};
  if (setup?.encryptedCredentials) {
    try {
      creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
    } catch {
      /* 走 env 回退 */
    }
  }
  // base：凭据区（baseEnvVar 键）> env
  let baseUrl = "";
  baseUrl = (await decryptOrEmpty(creds[descriptor.baseEnvVar])) || process.env[descriptor.baseEnvVar]?.trim() || "";
  // auth：凭据区（按序）> env
  let authKey = "";
  for (const key of descriptor.authEnvKeys) {
    authKey = (await decryptOrEmpty(creds[key])) || process.env[key]?.trim() || "";
    if (authKey) break;
  }
  if (!baseUrl) {
    throw new Error(
      `${descriptor.label} 端点未配置：请在连接器配置页或服务端 env 提供 ${descriptor.baseEnvVar}`,
    );
  }
  if (!authKey) {
    throw new Error(
      `${descriptor.label} 鉴权未配置：请在连接器配置页或服务端 env 提供 ${descriptor.authEnvKeys.join(" / ")}`,
    );
  }
  // SSRF 防线：元数据端点硬阻断 + 合法性校验（base 由 ADMIN 级配置，仍纵深防御）
  assertNotMetadataHost(baseUrl);
  // 头注入防线：鉴权值禁止控制字符（进入 Authorization / X-API-Key 头）
  assertNoControlChars(authKey, `${descriptor.label} 鉴权值`);
  return { baseUrl: baseUrl.replace(/\/+$/, ""), authKey, descriptor, workspaceId, connectorId };
}

function authHeaders(auth: CustomApiAuthContext): Record<string, string> {
  switch (auth.descriptor.authStyle) {
    case "bearer":
      return { Authorization: `Bearer ${auth.authKey}` };
    case "x-api-key":
      return { "X-API-Key": auth.authKey };
    case "secret-header":
      return { "X-Webhook-Secret": auth.authKey };
  }
}

// ============================================================
// 动作 1：{prefix}.verify（端点可达性 + 鉴权判定）
// ============================================================

export interface CustomApiCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface CustomApiVerifyResult {
  baseUrl: string;
  reachable: boolean;
  /** 探测响应 HTTP 状态（401/403 = 端点可达但鉴权被拒，也是连通性证据） */
  httpStatus: number;
  authVerdict: "accepted" | "rejected" | "unknown";
}

export async function verifyCustomApi(
  kind: CustomApiKind,
  input: CustomApiCommonInput,
): Promise<CustomApiVerifyResult> {
  const auth = await loadCustomApiAuth(kind, input.workspaceId, input.connectorId);
  let httpStatus = 0;
  try {
    const resp = await fetch(`${auth.baseUrl}/`, {
      method: "GET",
      headers: authHeaders(auth),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    httpStatus = resp.status;
    // 主动消费 body 防连接悬挂
    await resp.text().catch(() => "");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await storeCustomReceipt(kind, {
      ...input,
      outcome: "failure",
      errorCode: "CUSTOM_API_UNREACHABLE",
      failureReason: `${auth.descriptor.label} 端点不可达: ${message.slice(0, 200)}`,
      compensationStrategy: "Read-only reachability probe failed. No compensation required.",
    });
    throw new Error(
      `${auth.descriptor.label} 端点不可达（${auth.baseUrl}）：${message.slice(0, 200)}。请确认服务已部署且 ${auth.descriptor.baseEnvVar} 指向正确地址`,
    );
  }
  const authVerdict: CustomApiVerifyResult["authVerdict"] =
    httpStatus === 401 || httpStatus === 403 ? "rejected" : httpStatus < 500 ? "accepted" : "unknown";
  const result: CustomApiVerifyResult = {
    baseUrl: auth.baseUrl,
    reachable: true,
    httpStatus,
    authVerdict,
  };
  await storeCustomReceipt(kind, {
    ...input,
    outcome: "success",
    response: { httpStatus, authVerdict },
    compensationStrategy: "Read-only reachability probe. No compensation required (read-only).",
  });
  return result;
}

// ============================================================
// 动作 2：{prefix}.call（通用调用，path/method/payload 由调用方按后端文档传入）
// ============================================================

export interface CustomApiCallInput extends CustomApiCommonInput {
  /** 以 / 开头的路径（拼在配置端点后） */
  path: string;
  method?: "GET" | "POST";
  payload?: Record<string, unknown>;
}

export interface CustomApiCallResult {
  path: string;
  method: string;
  httpStatus: number;
  response: unknown;
}

export async function callCustomApi(
  kind: CustomApiKind,
  input: CustomApiCallInput,
): Promise<CustomApiCallResult> {
  const path = input.path?.trim() ?? "";
  if (!path.startsWith("/")) {
    throw new Error("call 缺少有效 params.path（须以 / 开头，拼在配置端点后）");
  }
  // 路径注入防线：拒绝协议切换（://）、空白与控制字符（path 与 base 直接拼接）
  if (/[\s\x00-\x1f\x7f]/.test(path) || path.includes("://")) {
    throw new Error("call 的 params.path 含有非法字符（空白/控制字符/协议段）");
  }
  const method = input.method === "GET" ? "GET" : "POST";
  const auth = await loadCustomApiAuth(kind, input.workspaceId, input.connectorId);
  let resp: Response;
  try {
    resp = await fetch(`${auth.baseUrl}${path}`, {
      method,
      headers: {
        ...authHeaders(auth),
        ...(input.payload ? { "Content-Type": "application/json" } : {}),
      },
      body: input.payload && method === "POST" ? JSON.stringify(input.payload) : undefined,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await storeCustomReceipt(kind, {
      ...input,
      api: path,
      outcome: "failure",
      errorCode: "CUSTOM_API_REQUEST_FAILED",
      failureReason: message.slice(0, 200),
      compensationStrategy: "Request failed before reaching endpoint. No external side effect.",
    });
    throw new Error(`${auth.descriptor.label} 调用失败（网络层）: ${message.slice(0, 200)}`);
  }
  const bodyText = await resp.text();
  if (resp.status >= 400) {
    await storeCustomReceipt(kind, {
      ...input,
      api: path,
      outcome: "failure",
      errorCode: `CUSTOM_API_HTTP_${resp.status}`,
      failureReason: bodyText.slice(0, 200),
      compensationStrategy: "Endpoint rejected the call. No external side effect.",
    });
    throw new Error(
      `${auth.descriptor.label} 调用失败 HTTP ${resp.status}（GET ${path}）: ${bodyText.slice(0, 250)}`,
    );
  }
  let response: unknown = bodyText;
  try {
    response = JSON.parse(bodyText) as unknown;
  } catch {
    /* 非 JSON 原样返回 */
  }
  await storeCustomReceipt(kind, {
    ...input,
    api: path,
    outcome: "success",
    response: { path, method, httpStatus: resp.status, responseBytes: bodyText.length },
    compensationStrategy: "Read-oriented gateway call. Compensation per backend API semantics.",
  });
  return { path, method, httpStatus: resp.status, response };
}

// ============================================================
// ActionReceipt
// ============================================================

interface CustomReceiptInput extends CustomApiCommonInput {
  api?: string;
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeCustomReceipt(
  kind: CustomApiKind,
  input: CustomReceiptInput,
): Promise<string> {
  const receiptId = `rcpt-custom-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-custom-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-custom-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-custom-${crypto.randomUUID()}`,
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
    logger.warn(`[${kind}] ActionReceipt 存库失败`, {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
