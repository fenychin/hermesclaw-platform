/**
 * Google OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「Gmail」一键授权接入 Google OAuth 2.0（授权码 + refresh_token）。
 *
 * 流程：
 *   1. 构造授权 URL：accounts.google.com/o/oauth2/v2/auth
 *   2. 用户在 Google 授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token + refresh_token（oauth2.googleapis.com/token）
 *   4. 用 access_token 获取用户信息（www.googleapis.com/oauth2/v2/userinfo），展示邮箱
 *   5. 后续执行：Gmail 连接器解密 ConnectorSetup 里加密的 access_token / refresh_token 调用 Gmail API
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildGoogleUnifiedCallbackUri } from "@/lib/connectors/google-oauth-callback";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USER_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

/** Gmail 默认 scope：发送 + 只读（无需敏感范围即可收发邮件） */
const DEFAULT_SCOPES =
  "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 重定向 URL（与 Google OAuth App 后台配置完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** 授权 scope（空格分隔）；缺省为连接器默认 scope */
  scopes?: string;
}

/**
 * 读取 Google OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填凭据）。
 * 凭据优先级（2026-11-01，#027/#033 范式对齐）：ConnectorSetup 用户级解密 override
 * > 服务端 env（GOOGLE_OAUTH_CLIENT_ID/SECRET）——表单填写后无需管理员配 env 即可一键授权。
 */
export function getGoogleOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): GoogleOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim() || undefined,
    scopes: process.env.GOOGLE_OAUTH_SCOPES?.trim() || DEFAULT_SCOPES,
  };
}

/** 是否已配置 Google OAuth（决定前端渲染「Gmail 一键授权」还是手动填凭据） */
export function isGoogleOAuthConfigured(): boolean {
  return getGoogleOAuthConfig() !== null;
}

/**
 * 计算 Google（Gmail）OAuth 回调 URL（2026-11-10 统一回调范式）：
 * 优先 GOOGLE_OAUTH_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin + 统一
 * 回调路径（/api/connectors/google-oauth/callback，state 反查 connectorId），
 * 用户在 Google Cloud Console 终身只登记每个访问入口一条。
 */
export function getGoogleRedirectUri(origin: string, connectorId: string): string {
  const cfg = getGoogleOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildGoogleUnifiedCallbackUri(origin);
}

/** 构造 Google 网页授权 URL */
export function buildGoogleAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
}): string {
  const cfg = getGoogleOAuthConfig(params.override);
  if (!cfg) throw new Error("Google OAuth 未配置 GOOGLE_OAUTH_CLIENT_ID/GOOGLE_OAUTH_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    state: params.state,
    scope: params.scopes ?? cfg.scopes ?? "",
  });
  return `${GOOGLE_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface GoogleTokenInfo {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope: string;
  expiresIn?: number;
}

/** 用授权码 code 换取 access_token + refresh_token（access_type=offline 才会返回 refresh_token） */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<GoogleTokenInfo> {
  const cfg = getGoogleOAuthConfig(override);
  if (!cfg) throw new Error("Google OAuth 未配置 GOOGLE_OAUTH_CLIENT_ID/GOOGLE_OAUTH_CLIENT_SECRET");
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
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
      `Google 换 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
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
 * 用 refresh_token 换新的 access_token（grant_type=refresh_token）。
 * 供 gmail-connector 在 API 401 时自动续期（2026-10-31 UIRR #031）。
 * Google 可能轮换 refresh_token（响应含新 refresh_token 时调用方采用）。
 */
export async function refreshGoogleAccessToken(
  refreshToken: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
  // 用户级 override > 服务端 env（与 getGoogleOAuthConfig(override) 同款优先级）
  const clientId = override?.clientId?.trim() || process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = override?.clientSecret?.trim() || process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth 未配置：缺少服务端 GOOGLE_OAUTH_CLIENT_ID/SECRET");
  }
  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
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
      `Google 刷新 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return { accessToken: raw.access_token, refreshToken: raw.refresh_token, expiresIn: raw.expires_in };
}

export interface GoogleUserInfo {
  email?: string;
  name?: string;
  picture?: string;
}

/** 获取已授权用户信息（access_token） */
export async function getGoogleUserInfo(accessToken: string): Promise<GoogleUserInfo> {
  const resp = await fetch(GOOGLE_USER_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    email?: string;
    name?: string;
    picture?: string;
  };
  if (!resp.ok) {
    throw new Error(`Google 获取用户信息失败 ${resp.status}`);
  }
  return {
    email: raw.email,
    name: raw.name,
    picture: raw.picture,
  };
}
