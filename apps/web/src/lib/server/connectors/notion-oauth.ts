/**
 * Notion OAuth 2.0 帮助模块（服务端专用）
 *
 * 用途：连接器「Notion」一键授权接入 Notion Public Integration（OAuth 2.0）。
 *
 * 流程：
 *   1. 构造授权 URL：api.notion.com/v1/oauth/authorize
 *   2. 用户在 Notion 授权页选择工作空间并允许后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 access_token（POST api.notion.com/v1/oauth/token，
 *      Authorization: Basic base64(client_id:client_secret)）
 *   4. token 响应自带 workspace_name / owner 信息，直接用于展示
 *   5. 后续执行：Notion API 以加密 token 经 http-connector 调用
 *
 * 凭据优先级（2026-10-05 Zoho 模式）：用户在连接器表单填写的 Client ID/Secret
 * （ConnectorSetup 解密 override）> 服务端 env（NOTION_CLIENT_ID/SECRET）。
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";
import { buildNotionUnifiedCallbackUri } from "@/lib/connectors/notion-oauth-callback";

const NOTION_AUTHORIZE_URL = "https://api.notion.com/v1/oauth/authorize";
const NOTION_TOKEN_URL = "https://api.notion.com/v1/oauth/token";
const NOTION_BOT_INFO_URL = "https://api.notion.com/v1/users/me";

export interface NotionOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 重定向 URL（与 Notion Integration 后台 Redirect URIs 完全一致）；缺省由 origin + 回调路径派生 */
  redirectUri?: string;
}

/** 读取 Notion OAuth 配置；未配置 Client ID/Client Secret 返回 null（前端降级为手动填 Internal Token） */
export function getNotionOAuthConfig(override?: {
  clientId?: string | null;
  clientSecret?: string | null;
}): NotionOAuthConfig | null {
  const clientId = override?.clientId?.trim() || process.env.NOTION_CLIENT_ID?.trim();
  const clientSecret =
    override?.clientSecret?.trim() || process.env.NOTION_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: process.env.NOTION_REDIRECT_URI?.trim() || undefined,
  };
}

/** 是否已配置 Notion OAuth（服务端 env 维度，供 start 路由提示缺省配置） */
export function isNotionOAuthConfigured(): boolean {
  return getNotionOAuthConfig() !== null;
}

/**
 * 计算 Notion OAuth 回调 URL（2026-11-10 统一回调范式）：
 * 优先 NOTION_REDIRECT_URI（部署侧显式登记的固定地址），否则 origin + 统一回调
 * 路径（/api/connectors/notion-oauth/callback，state 反查 connectorId），
 * 用户在 Notion Integration 后台终身只登记每个访问入口一条。
 */
export function getNotionRedirectUri(origin: string, connectorId: string): string {
  const cfg = getNotionOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  void connectorId; // 统一回调不再依赖实例 ID（保留参数兼容既有调用方签名）
  return buildNotionUnifiedCallbackUri(origin);
}

/** 构造 Notion 网页授权 URL（owner=user 表示授权给个人） */
export function buildNotionAuthorizeUrl(params: {
  redirectUri: string;
  state: string;
  override?: { clientId?: string | null; clientSecret?: string | null };
}): string {
  const cfg = getNotionOAuthConfig(params.override);
  if (!cfg) throw new Error("Notion OAuth 未配置 NOTION_CLIENT_ID/NOTION_CLIENT_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    owner: "user",
    state: params.state,
  });
  return `${NOTION_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface NotionTokenInfo {
  accessToken: string;
  tokenType: string;
  workspaceName?: string;
  ownerEmail?: string;
}

/**
 * 用授权码 code 换取 internal access_token（Basic 认证）。
 * Notion 无 refresh token（token 长期有效，撤权需在 Notion 侧手动断开）。
 */
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  override?: { clientId?: string | null; clientSecret?: string | null },
): Promise<NotionTokenInfo> {
  const cfg = getNotionOAuthConfig(override);
  if (!cfg) throw new Error("Notion OAuth 未配置 NOTION_CLIENT_ID/NOTION_CLIENT_SECRET");
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
  const resp = await fetch(NOTION_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${basic}`,
    },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
    workspace_name?: string | null;
    owner?: { person?: { email?: string } } | null;
  };
  if (!resp.ok || !raw.access_token) {
    throw new Error(
      `Notion 换 token 失败 ${resp.status}: ${raw.error_description ?? raw.error ?? JSON.stringify(raw)}`,
    );
  }
  return {
    accessToken: raw.access_token,
    tokenType: raw.token_type ?? "bearer",
    workspaceName: raw.workspace_name ?? undefined,
    ownerEmail: raw.owner?.person?.email,
  };
}

export interface NotionUserInfo {
  workspaceName?: string;
  email?: string;
  name?: string;
}

/** 获取 bot/工作空间信息（GET /v1/users/me，含 workspace_name；失败抛出由外层兜底） */
export async function getNotionUserInfo(accessToken: string): Promise<NotionUserInfo> {
  const resp = await fetch(NOTION_BOT_INFO_URL, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Notion-Version": "2022-06-28",
    },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    name?: string;
    bot?: {
      workspace_name?: string | null;
      owner?: { person?: { email?: string } } | null;
    };
  };
  if (!resp.ok) {
    throw new Error(`Notion 获取工作空间信息失败 ${resp.status}`);
  }
  return {
    workspaceName: raw.bot?.workspace_name ?? undefined,
    email: raw.bot?.owner?.person?.email,
    name: raw.bot?.workspace_name ?? raw.name,
  };
}
