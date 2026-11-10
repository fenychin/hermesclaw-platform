/**
 * Slack OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「Slack」一键授权接入 Slack App（oauth.v2.access）。
 *
 * 流程：
 *   1. 构造授权 URL：slack.com/oauth/v2/authorize
 *   2. 用户在 Slack 授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 bot access_token（slack.com/api/oauth.v2.access）
 *   4. 用 token 调 auth.test 获取团队/用户信息，展示团队名
 *   5. 后续执行：Slack Web API（chat.postMessage 等）以加密 token 经网关/http 调用
 *
 * 凭据优先级（2026-10-05 Zoho 模式）：用户在连接器表单填写的 Client ID/Secret
 * （ConnectorSetup 解密 override）> 服务端 env（SLACK_CLIENT_ID/SECRET）。
 *
 * 回调地址（2026-11-10 事故根治）：固定走 /api/connectors/slack-oauth/callback
 * （state 反查 connectorId，见 lib/connectors/slack-oauth-callback.ts）。此前按实例
 * 派生 /api/connectors/{connectorId}/oauth/callback —— Slack 的 Redirect URLs 是逐字
 * 匹配白名单，每个新/重建连接器都换 UUID，用户登记过的地址立刻失配，授权页报
 * 「redirect_uri did not match any configured URIs」。统一回调后每个访问入口终身
 * 只登记一条，全部 Slack 实例复用。
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildSlackUnifiedCallbackUri } from "@/lib/connectors/slack-oauth-callback";

const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
const SLACK_TOKEN_URL = "https://slack.com/api/oauth.v2.access";
const SLACK_AUTH_TEST_URL = "https://slack.com/api/auth.test";

/** Bot Token Scopes：发消息 + 读频道 + 读用户/团队（最小可用集） */
const DEFAULT_SCOPES = "chat:write,channels:read,groups:read,im:read,users:read,team:read";

export interface SlackOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 重定向 URL（与 Slack App 后台 Redirect URLs 完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
  /** Bot Token Scopes（逗号分隔）；缺省为连接器默认 scope */
  scopes?: string;
}

/** 读取 Slack OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填 Bot Token） */
export function getSlackOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): SlackOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.SLACK_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.SLACK_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.SLACK_REDIRECT_URI?.trim() || undefined,
    scopes: process.env.SLACK_SCOPES?.trim() || DEFAULT_SCOPES,
  };
}

/** 是否已配置 Slack OAuth（服务端 env 维度，供 start 路由提示缺省配置） */
export function isSlackOAuthConfigured(): boolean {
  return getSlackOAuthConfig() !== null;
}

/**
 * 计算 Slack OAuth 回调 URL（2026-11-10 统一回调范式，对齐 Zoho / HubSpot）：
 * 优先 SLACK_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin + 统一回调
 * 路径（/api/connectors/slack-oauth/callback，state 反查 connectorId）。
 * 用户在 Slack App 后台终身只登记每个访问入口一条。
 */
export function getSlackRedirectUri(origin: string, connectorId: string): string {
  const cfg = getSlackOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildSlackUnifiedCallbackUri(origin);
}

/** 构造 Slack 网页授权 URL */
export function buildSlackAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  scopes?: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
}): string {
  const cfg = getSlackOAuthConfig(params.override);
  if (!cfg) throw new Error("Slack OAuth 未配置 SLACK_CLIENT_ID/SLACK_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    state: params.state,
    scope: params.scopes ?? cfg.scopes ?? "",
    user_scope: "",
  });
  return `${SLACK_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface SlackTokenInfo {
  accessToken: string;
  tokenType: string;
  scope: string;
  teamName?: string;
}

/** 用授权码 code 换取 bot access_token（Slack 默认 token 长期有效，无 refresh token） */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<SlackTokenInfo> {
  const cfg = getSlackOAuthConfig(override);
  if (!cfg) throw new Error("Slack OAuth 未配置 SLACK_CLIENT_ID/SLACK_CLIENT_SECRET");
  const resp = await fetch(SLACK_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
    }).toString(),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    access_token?: string;
    token_type?: string;
    scope?: string;
    team?: { name?: string };
  };
  if (!resp.ok || !raw.ok || !raw.access_token) {
    throw new Error(
      `Slack 换 token 失败 ${resp.status}: ${raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    tokenType: raw.token_type ?? "bot",
    scope: raw.scope ?? "",
    teamName: raw.team?.name,
  };
}

export interface SlackUserInfo {
  teamName?: string;
  userName?: string;
}

/** 获取授权团队/用户信息（auth.test，失败抛出由外层兜底） */
export async function getSlackUserInfo(accessToken: string): Promise<SlackUserInfo> {
  const resp = await fetch(SLACK_AUTH_TEST_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    team?: string;
    user?: string;
  };
  if (!resp.ok || !raw.ok) {
    throw new Error(`Slack 获取团队信息失败 ${resp.status}: ${raw.error ?? ""}`);
  }
  return { teamName: raw.team, userName: raw.user };
}
