/**
 * Zoho OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「Zoho CRM」「Zoho Mail（企业邮箱）」一键授权接入 Zoho OAuth 2.0
 *（授权码 + refresh_token），与 google-oauth / microsoft-oauth 同款 provider 模式。
 *
 * 流程：
 *   1. 构造授权 URL：{accountsUrl}/oauth/v2/auth（access_type=offline + prompt=consent 才返回 refresh_token）
 *   2. 用户在 Zoho 授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token + refresh_token（{accountsUrl}/oauth/v2/token）
 *   4. 用 access_token 获取用户信息（{accountsUrl}/oauth/user/info），展示邮箱
 *   5. 后续执行：解密 ConnectorSetup 里加密的 access_token / refresh_token 调用 Zoho API
 *
 * Zoho 特有约定（与 Google/Microsoft 的差异）：
 *   - scope 以**逗号**分隔（非空格），如 `ZohoCRM.modules.ALL,ZohoCRM.settings.ALL`
 *   - 一个 Server-based Client 可同时服务 CRM / Mail：scope 在授权时按次请求
 *   - 数据中心（DC）不同则 accounts 域名不同：.com（默认）/ .eu / .in / .com.cn /
 *     .com.au / .jp / .sa / .ca —— 通过 ZOHO_OAUTH_ACCOUNTS_URL 覆盖
 *   - 2026-10-07 统一回调：Zoho 连接器固定走 /api/connectors/zoho-oauth/callback
 *     （state 反查 connectorId），见 lib/connectors/zoho-oauth-callback.ts；
 *     每个发起授权的访问入口（本地/生产）都须在 Zoho API Console 把该入口的
 *     完整回调地址逐字登记进 Authorized Redirect URIs，缺一条即报「无效的重定向URL」
 *
 * 环境变量（.env.example 有同步说明）：
 *   ZOHO_OAUTH_CLIENT_ID / ZOHO_OAUTH_CLIENT_SECRET  —— 必填（缺省时前端降级为手动填凭据）
 *   ZOHO_OAUTH_REDIRECT_URI                          —— 可选，覆盖派生回调地址
 *   ZOHO_OAUTH_ACCOUNTS_URL                          —— 可选，默认 https://accounts.zoho.com
 *   ZOHO_CRM_OAUTH_SCOPES / ZOHO_MAIL_OAUTH_SCOPES   —— 可选，覆盖默认 scope
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildZohoUnifiedCallbackUri } from "@/lib/connectors/zoho-oauth-callback";

/** 默认 Zoho Accounts 端点（US 数据中心；.eu/.in/.com.cn 等通过 env 覆盖） */
const DEFAULT_ZOHO_ACCOUNTS_URL = "https://accounts.zoho.com";

/** Zoho CRM 默认 scope（逗号分隔是 Zoho 约定）：模块读写 + 设置读 */
export const DEFAULT_ZOHO_CRM_SCOPES =
  "ZohoCRM.modules.ALL,ZohoCRM.settings.READ";

/** Zoho Mail 默认 scope：邮件读写 + 账户信息读 */
export const DEFAULT_ZOHO_MAIL_SCOPES =
  "ZohoMail.messages.ALL,ZohoMail.accounts.READ";

export interface ZohoOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Zoho Accounts 端点（按数据中心区分） */
  accountsUrl: string;
  /** 重定向 URL（与 Zoho API Console 中登记的 Authorized Redirect URI 完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** 授权 scope（逗号分隔）；缺省为该连接器类别的默认 scope */
  scopes?: string;
}

/** 读取 Zoho OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填凭据） */
export function getZohoOAuthConfig(): ZohoOAuthConfig | null {
  const clientId = process.env.ZOHO_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.ZOHO_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const accountsUrl = (
    process.env.ZOHO_OAUTH_ACCOUNTS_URL?.trim() || DEFAULT_ZOHO_ACCOUNTS_URL
  ).replace(/\/+$/, "");
  return {
    clientId,
    clientSecret,
    accountsUrl,
    redirectUri: process.env.ZOHO_OAUTH_REDIRECT_URI?.trim() || undefined,
  };
}

/**
 * 2026-10-07 用户级凭据兜底 + 实例级数据中心：
 * 服务端 env 未配置 Zoho OAuth 时，允许使用用户在连接器配置表单里填写的
 * Client ID/Secret（ConnectorSetup 解密后）完成一键授权；ZOHO_DC（CN/COM）
 * 支持国际版与中国版全打通（accountsUrlOverride 优先于 env 的 ACCOUNTS_URL）。
 *
 * 优先级：显式 override（用户级） > 服务端 env（全局）。均缺失返回 null。
 */
export function getZohoOAuthConfigWithOverride(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
  /** 实例级数据中心端点（如 https://accounts.zoho.com.cn），优先于 env */
  accountsUrlOverride?: string | null;
}): ZohoOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.ZOHO_OAUTH_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.ZOHO_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const accountsUrl = (
    override?.accountsUrlOverride?.trim() ||
    process.env.ZOHO_OAUTH_ACCOUNTS_URL?.trim() ||
    DEFAULT_ZOHO_ACCOUNTS_URL
  ).replace(/\/+$/, "");
  return {
    clientId,
    clientSecret,
    accountsUrl,
    redirectUri: process.env.ZOHO_OAUTH_REDIRECT_URI?.trim() || undefined,
  };
}

/** 是否已配置 Zoho OAuth（决定前端渲染「一键授权」还是手动填凭据） */
export function isZohoOAuthConfigured(): boolean {
  return getZohoOAuthConfig() !== null;
}

/**
 * 计算 Zoho OAuth 回调 URL：优先 ZOHO_OAUTH_REDIRECT_URI（部署侧显式登记的固定
 * 地址），否则 origin + 统一回调路径（与发起侧/回调侧/前端展示共用同一常量，
 * 见 lib/connectors/zoho-oauth-callback.ts，结构上保证三处逐字一致）。
 *
 * 2026-10-12 修复：f21bda83 起 start/callback 两侧绕开本函数内联拼接统一路径，
 * 本函数的 env 覆盖契约被架空（.env.example 已文档化）且回退值仍指向已废弃的
 * 按实例路径 —— 现重新作为 Zoho redirect_uri 的唯一实现，start/callback 均调用。
 */
export function getZohoRedirectUri(origin: string, _connectorId: string): string {
  const cfg = getZohoOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  return buildZohoUnifiedCallbackUri(origin);
}

/** 构造 Zoho 网页授权 URL（defaultScopes 由 zoho-crm / zoho-mail 分别注入） */
export function buildZohoAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  /** 未在 env 覆盖时使用的默认 scope（逗号分隔） */
  defaultScopes?: string;
  /** 用户级凭据 override（ConnectorSetup 解密后），优先于服务端 env */
  override?: {
    clientId?: string | null;
    clientSecret?: string | null;
    accountsUrlOverride?: string | null;
  };
}): string {
  const cfg = getZohoOAuthConfigWithOverride(params.override);
  if (!cfg) {
    throw new Error(
      "Zoho OAuth 未配置：缺少服务端 ZOHO_OAUTH_CLIENT_ID/SECRET，且该连接器未保存 Client 凭据",
    );
  }
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    scope: params.scopes ?? cfg.scopes ?? params.defaultScopes ?? "",
    redirect_uri: params.redirectUri,
    // access_type=offline + prompt=consent：Zoho 只在首次授权（或强制 consent）时下发 refresh_token
    access_type: "offline",
    prompt: "consent",
    state: params.state,
  });
  return `${cfg.accountsUrl}/oauth/v2/auth?${qs.toString()}`;
}

export interface ZohoTokenInfo {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope: string;
  expiresIn?: number;
  /** Zoho 返回的 API 域名（如 https://www.zohoapis.com，后续 REST 调用按它路由） */
  apiDomain?: string;
}

/** 用授权码 code 换取 access_token + refresh_token（POST form，Zoho 不收 JSON） */
export async function exchangeZohoCodeForToken(
  code: string,
  redirectUri: string,
  override?: {
    clientId?: string | null;
    clientSecret?: string | null;
    accountsUrlOverride?: string | null;
  },
): Promise<ZohoTokenInfo> {
  const cfg = getZohoOAuthConfigWithOverride(override);
  if (!cfg) {
    throw new Error(
      "Zoho OAuth 未配置：缺少服务端 ZOHO_OAUTH_CLIENT_ID/SECRET，且该连接器未保存 Client 凭据",
    );
  }
  const resp = await fetch(`${cfg.accountsUrl}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
    }).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    scope?: string;
    expires_in?: string | number;
    api_domain?: string;
    error?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `Zoho 换 token 失败 ${resp.status}: ${raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token,
    tokenType: raw.token_type ?? "Bearer",
    scope: raw.scope ?? "",
    expiresIn:
      typeof raw.expires_in === "string"
        ? Number(raw.expires_in)
        : raw.expires_in,
    apiDomain: raw.api_domain,
  };
}

/**
 * 用 refresh_token 换取新的 access_token（grant_type=refresh_token）。
 *
 * Zoho 的 refresh_token 长期有效且通常不轮换（响应一般不回新的 refresh_token，
 * 若返回则由调用方采用新值）。供执行器在 access_token 过期（API 401）时自动续期。
 */
export async function refreshZohoAccessToken(
  refreshToken: string,
  override?: {
    clientId?: string | null;
    clientSecret?: string | null;
    accountsUrlOverride?: string | null;
  },
): Promise<ZohoTokenInfo> {
  const cfg = getZohoOAuthConfigWithOverride(override);
  if (!cfg) {
    throw new Error(
      "Zoho OAuth 未配置：缺少服务端 ZOHO_OAUTH_CLIENT_ID/SECRET，且该连接器未保存 Client 凭据",
    );
  }
  const resp = await fetch(`${cfg.accountsUrl}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    }).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    scope?: string;
    expires_in?: string | number;
    api_domain?: string;
    error?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `Zoho 刷新 token 失败 ${resp.status}: ${raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    // Zoho 通常不轮换 refresh_token：响应缺失时沿用原值
    refreshToken: raw.refresh_token ?? refreshToken,
    tokenType: raw.token_type ?? "Bearer",
    scope: raw.scope ?? "",
    expiresIn:
      typeof raw.expires_in === "string"
        ? Number(raw.expires_in)
        : raw.expires_in,
    apiDomain: raw.api_domain,
  };
}

export interface ZohoUserInfo {
  email?: string;
  name?: string;
}

/** 获取已授权用户信息（Zoho Accounts user info；失败由调用方兜底展示 displayName） */
export async function getZohoUserInfo(accessToken: string): Promise<ZohoUserInfo> {
  const cfg = getZohoOAuthConfig();
  const accountsUrl = cfg?.accountsUrl ?? DEFAULT_ZOHO_ACCOUNTS_URL;
  const resp = await fetch(`${accountsUrl}/oauth/user/info`, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    Email?: string;
    Display_Name?: string;
  };
  if (!resp.ok) {
    throw new Error(`Zoho 获取用户信息失败 ${resp.status}`);
  }
  return {
    email: raw.Email,
    name: raw.Display_Name,
  };
}
