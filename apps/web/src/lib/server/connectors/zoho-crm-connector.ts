/**
 * Zoho CRM REST 执行器（OAuth2）—— 对话内执行通道（2026-10-31 UIRR #029）
 *
 * 背景：#028 补齐 Zoho Mail 后，`zoho-crm` 连接器在对话内仍无执行通道
 * （`inferConnectorKind` 返回 null），模型只能 improvising 用同 OAuth 体系的
 * Mail 动做代理验证，语义错位。本执行器为能力目录补齐 `zoho-crm.modules`
 * （只读验连：列出可用模块，验证授权与连通）。
 *
 * 复用 zoho-connector-shared.ts（凭据装载 / 401 自动刷新 / 回执），本文件仅
 * 实现 CRM API 域名推导、端点与响应解析。CRM 写操作（客户/交易增改）后续
 * 按本范式扩展动作并维持 L3 门禁（#029 退出条件）。
 *
 * CRM API 域名推导优先级：
 *   1. env ZOHO_CRM_API_BASE_URL（显式覆盖）
 *   2. ConnectorSetup 持久化的 accountsUrl → 同域推导（accounts.zoho.* → www.zohoapis.*）
 *   3. ConnectorSetup 加密 ZOHO_DC（解密后映射）
 *   4. env ZOHO_OAUTH_ACCOUNTS_URL → 同域推导
 *   5. 默认 https://www.zohoapis.com
 *
 * scope 对应：模板默认 scope 含 ZohoCRM.settings.READ（modules 端点所需）。
 */
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import {
  loadZohoExecutorAuth,
  zohoApiFetch,
  mapZohoApiError,
  storeZohoReceipt,
} from "@/lib/server/connectors/zoho-connector-shared";
import { mapZohoDcToAccountsUrl } from "@/lib/server/connectors/oauth-providers";

// ============================================================
// 端点推导
// ============================================================

/** accounts 域名 → CRM API 域名（https://accounts.zoho.com.cn → https://www.zohoapis.com.cn） */
export function deriveCrmApiBase(accountsUrl: string): string {
  if (!accountsUrl.startsWith("https://accounts.zoho")) {
    throw new Error(`无法从 accounts 端点推导 CRM API 域名: ${accountsUrl}`);
  }
  return accountsUrl.replace("://accounts.zoho", "://www.zohoapis");
}

/**
 * 解析 CRM API 域名（见文件头优先级）。
 * @param persistedAccountsUrl 上次刷新持久化到 ConnectorSetup 的 accounts 端点
 * @param decryptedDc 解密后的 ZOHO_DC（COM=国际版 / 其他=中国版），缺省传 null
 */
export function resolveZohoCrmApiBase(
  persistedAccountsUrl?: string | null,
  decryptedDc?: string | null,
): string {
  const override = process.env.ZOHO_CRM_API_BASE_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  if (persistedAccountsUrl) return deriveCrmApiBase(persistedAccountsUrl);
  if (decryptedDc) return deriveCrmApiBase(mapZohoDcToAccountsUrl(decryptedDc));
  const envAccounts = process.env.ZOHO_OAUTH_ACCOUNTS_URL?.trim();
  if (envAccounts) return deriveCrmApiBase(envAccounts.replace(/\/+$/, ""));
  return "https://www.zohoapis.com";
}

// ============================================================
// 动作：zoho-crm.modules（只读验连）
// ============================================================

export interface ZohoCrmModule {
  apiName: string;
  displayLabel?: string;
}

export interface ZohoCrmCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

/** 从响应中宽容提取模块数组（裸数组 / {modules:[...]} / {data:[...]}}） */
export function extractZohoModuleArray(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.modules)) return obj.modules as Array<Record<string, unknown>>;
    if (Array.isArray(obj.data)) return obj.data as Array<Record<string, unknown>>;
  }
  return [];
}

/**
 * GET /crm/v3/settings/modules —— 列出可用模块（连通性只读验证）。
 * 模板默认 scope 的 ZohoCRM.settings.READ 覆盖该端点。
 */
export async function listZohoCrmModules(
  input: ZohoCrmCommonInput,
): Promise<{ modules: ZohoCrmModule[] }> {
  const auth = await loadZohoExecutorAuth(input.workspaceId, input.connectorId);
  const crmApiBase = resolveZohoCrmApiBase(auth.accountsUrlOverride, auth.dc);
  const resp = await zohoApiFetch(
    `${crmApiBase}/crm/v3/settings/modules`,
    { method: "GET" },
    auth,
  );
  const bodyText = await resp.text();
  if (!resp.ok) {
    await storeZohoReceipt({
      ...input,
      outcome: "failure",
      errorCode: `ZOHO_HTTP_${resp.status}`,
      failureReason: mapZohoApiError(resp.status, bodyText),
      compensationStrategy: "Read-only Zoho CRM modules listing. No compensation required.",
    });
    throw new Error(mapZohoApiError(resp.status, bodyText));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bodyText) as unknown;
  } catch {
    throw new Error(`Zoho CRM API 返回非 JSON 响应（HTTP ${resp.status}）: ${bodyText.slice(0, 200)}`);
  }
  const modules = extractZohoModuleArray(raw)
    .map((m) => ({
      apiName: String(m.api_name ?? m.apiName ?? ""),
      displayLabel:
        typeof m.display_label === "string"
          ? m.display_label
          : typeof m.displayLabel === "string"
            ? m.displayLabel
            : undefined,
    }))
    .filter((m) => m.apiName.length > 0);
  if (modules.length === 0) {
    const hint = readZohoCrmBusinessError(raw) ?? bodyText.slice(0, 300);
    await storeZohoReceipt({
      ...input,
      outcome: "failure",
      errorCode: "ZOHO_CRM_MODULES_UNRECOGNIZED",
      failureReason: hint.slice(0, 200),
      compensationStrategy: "Read-only listing returned no usable module data. No compensation required.",
    });
    throw new Error(
      `Zoho CRM 模块列表为空或响应形态未识别（HTTP ${resp.status}）。该授权账号可能未开通 CRM 服务、scope 缺失或数据中心不匹配。响应摘要: ${hint}`,
    );
  }
  await storeZohoReceipt({
    ...input,
    outcome: "success",
    // 基线快照（2026-10-31 用户约定）：apiName 清单入回执，后续新增自定义模块
    // 或授权过期时，可与最近一次成功回执做差集对比排查
    response: {
      moduleCount: modules.length,
      modules: modules.slice(0, 50).map((m) => m.apiName),
    },
    compensationStrategy:
      "This action performed a read-only Zoho CRM modules listing. No compensation required (read-only).",
  });
  return { modules };
}

/** Zoho 200 响应体内携带业务错误的识别（code/message 形态） */
export function readZohoCrmBusinessError(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const code = typeof obj.code === "string" ? obj.code : typeof obj.errorCode === "string" ? obj.errorCode : null;
  const message =
    typeof obj.message === "string"
      ? obj.message
      : typeof obj.description === "string"
        ? obj.description
        : null;
  if (!code && !message) return null;
  return `Zoho 业务错误${code ? ` ${code}` : ""}${message ? `: ${message}` : ""}`;
}
