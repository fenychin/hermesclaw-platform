/**
 * GitHub OAuth App 帮助模块（服务端专用）
 *
 * 用途：连接器「GitHub」一键授权接入 GitHub OAuth App（OAuth 2.0）。
 *
 * 流程：
 *   1. 构造授权 URL：github.com/login/oauth/authorize
 *   2. 用户在 GitHub 授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token（github.com/login/oauth/access_token）
 *   4. 用 access_token 获取用户信息（api.github.com/user），展示 login / 头像
 *   5. 后续执行：github-connector 解密 ConnectorSetup 里加密的 access_token 调用 GitHub API
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildGitHubUnifiedCallbackUri } from "@/lib/connectors/github-oauth-callback";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";

export interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 重定向 URL（与 GitHub OAuth App 后台配置完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** 授权 scope（空格分隔）；缺省为连接器默认 scope */
  scopes?: string;
}

/**
 * 读取 GitHub OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填 token）。
 * 凭据优先级（2026-10-31，与 #027 HubSpot 范式对齐）：ConnectorSetup 用户级解密 override
 * > 服务端 env（GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET）——表单填写后无需管理员配 env 即可一键授权。
 */
export function getGitHubOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): GitHubOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.GITHUB_REDIRECT_URI?.trim() || undefined,
    scopes:
      process.env.GITHUB_SCOPES?.trim() ||
      "repo read:org read:user user:email",
  };
}

/** 是否已配置 GitHub OAuth（决定前端渲染「GitHub 一键授权」还是手动填 token） */
export function isGitHubOAuthConfigured(): boolean {
  return getGitHubOAuthConfig() !== null;
}

/**
 * 计算 GitHub OAuth 回调 URL（2026-11-10 统一回调范式，对齐 Zoho / HubSpot / Slack）：
 * 优先 GITHUB_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin + 统一回调路径
 * （/api/connectors/github-oauth/callback，state 反查 connectorId）。
 * GitHub OAuth App 只有一个 callback URL 字段，统一回调后全部实例复用。
 */
export function getGitHubRedirectUri(origin: string, connectorId: string): string {
  const cfg = getGitHubOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildGitHubUnifiedCallbackUri(origin);
}

/** 构造 GitHub 网页授权 URL */
export function buildGitHubAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
}): string {
  const cfg = getGitHubOAuthConfig(params.override);
  if (!cfg) throw new Error("GitHub OAuth 未配置 GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    scope: params.scopes ?? cfg.scopes ?? "",
  });
  return `${GITHUB_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface GitHubTokenInfo {
  accessToken: string;
  tokenType: string;
  scope: string;
}

/** 用授权码 code 换取 user access_token（override = ConnectorSetup 用户级 Client 凭据；
 *  codeVerifier 为统一 provider 接口占位——GitHub OAuth App 无 PKCE，不使用） */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
  _codeVerifier?: string,
): Promise<GitHubTokenInfo> {
  const cfg = getGitHubOAuthConfig(override);
  if (!cfg) throw new Error("GitHub OAuth 未配置 GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET");
  const resp = await fetch(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `GitHub 换 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    tokenType: raw.token_type ?? "bearer",
    scope: raw.scope ?? "",
  };
}

export interface GitHubUserInfo {
  login?: string;
  name?: string;
  email?: string;
  avatarUrl?: string;
}

/** 获取已授权用户信息（access_token） */
export async function getGitHubUserInfo(accessToken: string): Promise<GitHubUserInfo> {
  const resp = await fetch(GITHUB_USER_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json" },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    login?: string;
    name?: string;
    email?: string;
    avatar_url?: string;
  };
  if (!resp.ok) {
    throw new Error(`GitHub 获取用户信息失败 ${resp.status}`);
  }
  return {
    login: raw.login,
    name: raw.name,
    email: raw.email,
    avatarUrl: raw.avatar_url,
  };
}
