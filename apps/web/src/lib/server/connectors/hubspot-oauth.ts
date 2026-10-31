/**
 * HubSpot OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「HubSpot」一键授权接入 HubSpot Public App（OAuth 2.0）。
 *
 * 流程：
 *   1. 构造授权 URL：app.hubspot.com/oauth/authorize
 *   2. 用户在 HubSpot 授权页选择账号并同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token + refresh_token（api.hubapi.com/oauth/v1/token）
 *   4. 用 access_token 调 oauth/v1/access-tokens/{token} 获取授权用户/Hub ID，展示邮箱
 *   5. 后续执行：HubSpot CRM API（contacts/deals）以加密 token 经 http-connector 调用
 *
 * 凭据优先级（2026-10-05 Zoho 模式）：用户在连接器表单填写的 Client ID/Secret
 * （ConnectorSetup 解密 override）> 服务端 env（HUBSPOT_CLIENT_ID/SECRET）。
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildHubSpotUnifiedCallbackUri } from "@/lib/connectors/hubspot-oauth-callback";

const HUBSPOT_AUTHORIZE_URL = "https://app.hubspot.com/oauth/authorize";
const HUBSPOT_TOKEN_URL = "https://api.hubapi.com/oauth/v1/token";
const HUBSPOT_TOKEN_INFO_URL = "https://api.hubapi.com/oauth/v1/access-tokens";

/** 最小可用 scope：联系人读写 + 交易读 + 基础 OAuth */
const DEFAULT_SCOPES =
  "oauth crm.objects.contacts.read crm.objects.contacts.write crm.objects.deals.read";

export interface HubSpotOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 重定向 URL（与 HubSpot Public App 后台 Redirect URLs 完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** 授权 scope（空格分隔）；缺省为连接器默认 scope */
  scopes?: string;
}

/** 读取 HubSpot OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填 Private App Token） */
export function getHubSpotOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): HubSpotOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.HUBSPOT_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.HUBSPOT_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.HUBSPOT_REDIRECT_URI?.trim() || undefined,
    scopes: process.env.HUBSPOT_SCOPES?.trim() || DEFAULT_SCOPES,
  };
}

/** 是否已配置 HubSpot OAuth（服务端 env 维度，供 start 路由提示缺省配置） */
export function isHubSpotOAuthConfigured(): boolean {
  return getHubSpotOAuthConfig() !== null;
}

/**
 * 计算 HubSpot OAuth 回调 URL（2026-10-31 统一回调范式，对齐 Zoho #030）：
 * 优先 HUBSPOT_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin +
 * 统一回调路径（/api/connectors/hubspot-oauth/callback，state 反查 connectorId）。
 * 用户在 HubSpot 应用凭据的 Redirect URL 终身只登记每个访问入口一条。
 */
export function getHubSpotRedirectUri(origin: string, connectorId: string): string {
  const cfg = getHubSpotOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildHubSpotUnifiedCallbackUri(origin);
}

/** 构造 HubSpot 网页授权 URL（2026-10-31：支持 PKCE——新应用强制要求 code_challenge） */
export function buildHubSpotAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
  /** PKCE S256 challenge（requiresPkce 平台在 start 时生成传入） */
  codeChallenge?: string;
}): string {
  const cfg = getHubSpotOAuthConfig(params.override);
  if (!cfg) throw new Error("HubSpot OAuth 未配置 HUBSPOT_CLIENT_ID/HUBSPOT_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    state: params.state,
    scope: params.scopes ?? cfg.scopes ?? "",
  });
  if (params.codeChallenge) {
    qs.set("code_challenge", params.codeChallenge);
    qs.set("code_challenge_method", "S256");
  }
  return `${HUBSPOT_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface HubSpotTokenInfo {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresIn?: number;
}

/** 用授权码 code 换取 access_token + refresh_token（access_token 30 分钟过期，refresh 换新；PKCE 平台须回传 code_verifier） */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
  codeVerifier?: string,
): Promise<HubSpotTokenInfo> {
  const cfg = getHubSpotOAuthConfig(override);
  if (!cfg) throw new Error("HubSpot OAuth 未配置 HUBSPOT_CLIENT_ID/HUBSPOT_CLIENT_SECRET");
  const form: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
    code,
  };
  if (codeVerifier) form.code_verifier = codeVerifier;
  const resp = await fetch(HUBSPOT_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `HubSpot 换 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token,
    tokenType: raw.token_type ?? "bearer",
    expiresIn: raw.expires_in,
  };
}

/**
 * 用 refresh_token 换取新的 access_token（grant_type=refresh_token）。
 *
 * HubSpot OAuth access_token 约 30 分钟过期，执行器在 API 401 时自动续期。
 * 供 hubspot-connector 401 重试链调用（2026-10-31 UIRR #030）。
 */
export async function refreshHubSpotAccessToken(
  refreshToken: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<HubSpotTokenInfo> {
  const cfg = getHubSpotOAuthConfig(override);
  if (!cfg) {
    throw new Error("HubSpot OAuth 未配置：缺少服务端 HUBSPOT_CLIENT_ID/SECRET，且该连接器未保存 Client 凭据");
  }
  const resp = await fetch(HUBSPOT_TOKEN_URL, {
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
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `HubSpot 刷新 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token ?? refreshToken,
    tokenType: raw.token_type ?? "bearer",
    expiresIn: raw.expires_in,
  };
}

export interface HubSpotUserInfo {
  email?: string;
  name?: string;
  hubId?: number;
}

/** 获取授权用户信息（access-tokens 自省端点，失败抛出由外层兜底） */
export async function getHubSpotUserInfo(accessToken: string): Promise<HubSpotUserInfo> {
  const resp = await fetch(`${HUBSPOT_TOKEN_INFO_URL}/${encodeURIComponent(accessToken)}`, {
    method: "GET",
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    user?: string;
    hub_id?: number;
  };
  if (!resp.ok) {
    throw new Error(`HubSpot 获取用户信息失败 ${resp.status}`);
  }
  return { email: raw.user, name: raw.user, hubId: raw.hub_id };
}
