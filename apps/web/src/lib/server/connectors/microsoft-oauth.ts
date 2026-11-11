/**
 * Microsoft Graph OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「Outlook / Microsoft Graph」一键授权接入 Microsoft Identity Platform（v2.0）。
 *
 * 流程：
 *   1. 构造授权 URL：login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize
 *   2. 用户在 Microsoft 授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token + refresh_token（同 host 的 token 端点）
 *   4. 用 access_token 获取用户信息（graph.microsoft.com/v1.0/me），展示邮箱
 *   5. 后续执行：Outlook 连接器解密 ConnectorSetup 里加密的 access_token / refresh_token 调用 Graph API
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildMicrosoftUnifiedCallbackUri } from "@/lib/connectors/microsoft-oauth-callback";

const MS_AUTHORIZE_URL = (tenant: string) =>
  `https://login.microsoftonline.com/${tenant || "common"}/oauth2/v2.0/authorize`;
const MS_TOKEN_URL = (tenant: string) =>
  `https://login.microsoftonline.com/${tenant || "common"}/oauth2/v2.0/token`;
const MS_GRAPH_ME_URL = "https://graph.microsoft.com/v1.0/me";

/** Microsoft Graph 默认 scope：openid + profile + email + Mail 读写 + 刷新 token 所需 offline_access */
const DEFAULT_SCOPES =
  "openid profile email Mail.Read Mail.Send Calendars.Read Contacts.Read offline_access";

export interface MicrosoftOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 租户 ID：缺省 "common"（多租户）；可配置为具体租户 ID */
  tenantId?: string;
  /** 重定向 URL（与 Entra 应用后台配置完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** 授权 scope（空格分隔）；缺省为连接器默认 scope */
  scopes?: string;
}

/** 读取 Microsoft OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填凭据） */
/**
 * 读取 Microsoft OAuth 配置；未配置返回 null。凭据优先级（2026-11-01，#027/#033 范式）：
 * ConnectorSetup 用户级解密 override > 服务端 env（MS_AUTH_CLIENT_ID/SECRET）。
 */
export function getMicrosoftOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): MicrosoftOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.MS_AUTH_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.MS_AUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    tenantId: process.env.MS_AUTH_TENANT_ID?.trim() || "common",
    redirectUri: process.env.MS_AUTH_REDIRECT_URI?.trim() || undefined,
    scopes: process.env.MS_AUTH_SCOPES?.trim() || DEFAULT_SCOPES,
  };
}

/** 是否已配置 Microsoft OAuth（决定前端渲染「Outlook 一键授权」还是手动填凭据） */
export function isMicrosoftOAuthConfigured(): boolean {
  return getMicrosoftOAuthConfig() !== null;
}

/**
 * 计算 Microsoft（Outlook）OAuth 回调 URL（2026-11-10 统一回调范式）：
 * 优先 MS_AUTH_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin + 统一回调
 * 路径（/api/connectors/microsoft-oauth/callback，state 反查 connectorId），
 * 用户在 Entra 应用注册终身只登记每个访问入口一条。
 */
export function getMicrosoftRedirectUri(origin: string, connectorId: string): string {
  const cfg = getMicrosoftOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildMicrosoftUnifiedCallbackUri(origin);
}

/** 构造 Microsoft 网页授权 URL */
export function buildMicrosoftAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
}): string {
  const cfg = getMicrosoftOAuthConfig(params.override);
  if (!cfg) throw new Error("Microsoft OAuth 未配置 MS_AUTH_CLIENT_ID/MS_AUTH_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    response_mode: "query",
    state: params.state,
    scope: params.scopes ?? cfg.scopes ?? "",
  });
  return `${MS_AUTHORIZE_URL(cfg.tenantId ?? "common")}?${qs.toString()}`;
}

export interface MicrosoftTokenInfo {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope: string;
  expiresIn?: number;
}

/** 用授权码 code 换取 access_token + refresh_token（v2.0 端点，需 offline_access scope 才返回 refresh_token） */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<MicrosoftTokenInfo> {
  const cfg = getMicrosoftOAuthConfig(override);
  if (!cfg) throw new Error("Microsoft OAuth 未配置 MS_AUTH_CLIENT_ID/MS_AUTH_CLIENT_SECRET");
  const resp = await fetch(MS_TOKEN_URL(cfg.tenantId ?? "common"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      scope: cfg.scopes ?? DEFAULT_SCOPES,
    }).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    scope?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `Microsoft 换 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token,
    tokenType: raw.token_type ?? "Bearer",
    scope: raw.scope ?? "",
    expiresIn: raw.expires_in,
  };
}

/**
 * 用 refresh_token 换新的 access_token（grant_type=refresh_token，v2.0 端点）。
 * 供 outlook-connector 在 Graph API 401 时自动续期（2026-10-31 UIRR #031）。
 * scope 须含 offline_access 才持续返回 refresh_token；MS 通常轮换 refresh_token。
 */
export async function refreshMicrosoftAccessToken(
  refreshToken: string,
  override?: {
    clientId?: string | null;
    clientSecret?: string | null;
    tenantId?: string | null;
  },
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
  const clientId = override?.clientId?.trim() || process.env.MS_AUTH_CLIENT_ID?.trim();
  const clientSecret = override?.clientSecret?.trim() || process.env.MS_AUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Microsoft OAuth 未配置：缺少服务端 MS_AUTH_CLIENT_ID/SECRET");
  }
  const tenantId = override?.tenantId?.trim() || process.env.MS_AUTH_TENANT_ID?.trim() || "common";
  const resp = await fetch(MS_TOKEN_URL(tenantId), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      scope: process.env.MS_AUTH_SCOPES?.trim() || DEFAULT_SCOPES,
    }).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `Microsoft 刷新 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return { accessToken: raw.access_token, refreshToken: raw.refresh_token, expiresIn: raw.expires_in };
}

export interface MicrosoftUserInfo {
  displayName?: string;
  userPrincipalName?: string;
  email?: string;
  id?: string;
}

/** 获取已授权用户信息（access_token，调用 Graph /me） */
export async function getMicrosoftUserInfo(accessToken: string): Promise<MicrosoftUserInfo> {
  const resp = await fetch(MS_GRAPH_ME_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    displayName?: string;
    userPrincipalName?: string;
    mail?: string;
    id?: string;
  };
  if (!resp.ok) {
    throw new Error(`Microsoft 获取用户信息失败 ${resp.status}`);
  }
  return {
    displayName: raw.displayName,
    userPrincipalName: raw.userPrincipalName,
    email: raw.mail ?? raw.userPrincipalName,
    id: raw.id,
  };
}
