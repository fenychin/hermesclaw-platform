/**
 * 飞书开放平台 OAuth 帮助模块（v3.00.21.02-beta）
 *
 * 用途：通知渠道「飞书扫码授权」真实接入飞书 OAuth 2.0（自建应用）。
 *
 * 流程：
 *   1. 构造授权 URL（二维码内容）：accounts.feishu.cn/open-apis/authen/v1/authorize
 *   2. 用户在飞书授权页同意后，重定向携带 code + state 到回调路由
 *   3. 回调路由用 code 换 user_access_token（open.feishu.cn/open-apis/authen/v2/oauth/token）
 *   4. 用 user_access_token 获取用户信息（open.feishu.cn/open-apis/authen/v1/user_info）
 *   5. 后续推送：用 user_access_token 调 IM v1 给 open_id 发私聊消息
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";

const FEISHU_AUTHORIZE_URL = "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
const FEISHU_TOKEN_URL = "https://open.feishu.cn/open-apis/authen/v2/oauth/token";
const FEISHU_USER_INFO_URL = "https://open.feishu.cn/open-apis/authen/v1/user_info";
const FEISHU_MESSAGE_URL = "https://open.feishu.cn/open-apis/im/v1/messages";
const FEISHU_TENANT_TOKEN_URL =
  "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";

export interface FeishuOAuthConfig {
  appId: string;
  appSecret: string;
  /** 重定向 URL（与飞书后台配置完全一致）；缺省由 origin + /callback 派生 */
  redirectUri?: string;
  /** 授权 scope（空格分隔）；缺省不带 scope 参数（走应用默认授权） */
  scopes?: string;
}

/** 读取飞书 OAuth 配置；未配置 App ID/App Secret 返回 null（触发降级到自建确认页） */
export function getFeishuOAuthConfig(): FeishuOAuthConfig | null {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();
  if (!appId || !appSecret) return null;
  return {
    appId,
    appSecret,
    redirectUri: process.env.FEISHU_REDIRECT_URI?.trim() || undefined,
    scopes: process.env.FEISHU_SCOPES?.trim() || undefined,
  };
}

/** 是否已配置飞书 OAuth（决定 connect 返回真实授权 URL 还是自建确认页） */
export function isFeishuOAuthConfigured(): boolean {
  return getFeishuOAuthConfig() !== null;
}

/** 计算飞书授权回调 URL：优先 FEISHU_REDIRECT_URI，否则 origin + /callback */
export function getFeishuRedirectUri(origin: string): string {
  const cfg = getFeishuOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  return `${origin}/api/notification-channels/feishu/callback`;
}

/** 构造飞书网页授权 URL（作为二维码内容） */
export function buildFeishuAuthorizeUrl(params: { redirectUri: string; state: string }): string {
  const cfg = getFeishuOAuthConfig();
  if (!cfg) throw new Error("飞书 OAuth 未配置 FEISHU_APP_ID/FEISHU_APP_SECRET");
  const qs = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: params.redirectUri,
    state: params.state,
  });
  if (cfg.scopes) qs.set("scope", cfg.scopes);
  return `${FEISHU_AUTHORIZE_URL}?${qs.toString()}`;
}

export interface FeishuTokenInfo {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  name?: string;
  openId?: string;
}

/** 用授权码 code 换取 user_access_token */
export async function exchangeCodeForToken(code: string, redirectUri: string): Promise<FeishuTokenInfo> {
  const cfg = getFeishuOAuthConfig();
  if (!cfg) throw new Error("飞书 OAuth 未配置 FEISHU_APP_ID/FEISHU_APP_SECRET");
  const resp = await fetch(FEISHU_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    data?: Record<string, unknown>;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    name?: string;
    open_id?: string;
  };
  if (!resp.ok || (raw.code !== undefined && raw.code !== 0)) {
    throw new Error(`飞书换 token 失败 ${resp.status}: ${raw.msg ?? JSON.stringify(raw)}`);
  }
  const d = raw.data ?? raw;
  if (!d.access_token) {
    throw new Error(`飞书换 token 失败：响应缺少 access_token ${JSON.stringify(raw)}`);
  }
  return {
    accessToken: d.access_token as string,
    refreshToken: d.refresh_token as string | undefined,
    expiresIn: d.expires_in as number | undefined,
    name: d.name as string | undefined,
    openId: d.open_id as string | undefined,
  };
}

export interface FeishuUserInfo {
  openId?: string;
  unionId?: string;
  name?: string;
  avatarUrl?: string;
  email?: string;
}

/** 获取已授权用户信息（user_access_token） */
export async function getFeishuUserInfo(accessToken: string): Promise<FeishuUserInfo> {
  const resp = await fetch(FEISHU_USER_INFO_URL, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    data?: Record<string, unknown>;
    open_id?: string;
    union_id?: string;
    name?: string;
    avatar_url?: string;
    email?: string;
  };
  if (!resp.ok || (raw.code !== undefined && raw.code !== 0)) {
    throw new Error(`飞书获取用户信息失败 ${resp.status}: ${raw.msg ?? JSON.stringify(raw)}`);
  }
  const d = raw.data ?? raw;
  return {
    openId: d.open_id as string | undefined,
    unionId: d.union_id as string | undefined,
    name: d.name as string | undefined,
    avatarUrl: d.avatar_url as string | undefined,
    email: d.email as string | undefined,
  };
}

/** 用 user_access_token 给用户 open_id 发送文本私聊消息（IM v1） */
export async function sendFeishuUserMessage(params: {
  accessToken: string;
  openId: string;
  text: string;
}): Promise<void> {
  const resp = await fetch(`${FEISHU_MESSAGE_URL}?receive_id_type=open_id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      receive_id: params.openId,
      msg_type: "text",
      content: JSON.stringify({ text: params.text }),
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
  };
  if (!resp.ok || (raw.code !== undefined && raw.code !== 0)) {
    throw new Error(`飞书发消息失败 ${resp.status}: ${raw.msg ?? JSON.stringify(raw)}`);
  }
}

/** 用 App ID/App Secret 换取 tenant_access_token（应用身份，机器人发消息用） */
export async function getTenantAccessToken(): Promise<string> {
  const cfg = getFeishuOAuthConfig();
  if (!cfg) throw new Error("飞书 OAuth 未配置 FEISHU_APP_ID/FEISHU_APP_SECRET");
  const resp = await fetch(FEISHU_TENANT_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    tenant_access_token?: string;
  };
  if (!resp.ok || raw.code !== 0 || !raw.tenant_access_token) {
    throw new Error(
      `飞书获取 tenant_access_token 失败 ${raw.code ?? resp.status}: ${raw.msg ?? JSON.stringify(raw)}`,
    );
  }
  return raw.tenant_access_token;
}

/**
 * 用应用机器人（tenant_access_token）给用户 open_id 发送文本私聊消息（IM v1）。
 *
 * 与 sendFeishuUserMessage 的区别：user_access_token 是"代用户发消息"，
 * 发给授权用户本人时飞书 App 不显示（自己发给自己）；应用机器人发送则
 * 以应用身份触达用户，前提是用户与机器人建立过会话且应用有 im:message:send_as_bot 权限。
 */
export async function sendFeishuBotMessage(params: { openId: string; text: string }): Promise<void> {
  const token = await getTenantAccessToken();
  const resp = await fetch(`${FEISHU_MESSAGE_URL}?receive_id_type=open_id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      receive_id: params.openId,
      msg_type: "text",
      content: JSON.stringify({ text: params.text }),
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
  };
  if (!resp.ok || (raw.code !== undefined && raw.code !== 0)) {
    throw new Error(`飞书机器人发消息失败 ${raw.code ?? resp.status}: ${raw.msg ?? JSON.stringify(raw)}`);
  }
}

export async function sendFeishuBotCard(params: {
  openId: string;
  card: Record<string, unknown>;
}): Promise<void> {
  const token = await getTenantAccessToken();
  const resp = await fetch(`${FEISHU_MESSAGE_URL}?receive_id_type=open_id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      receive_id: params.openId,
      msg_type: "interactive",
      content: JSON.stringify(params.card),
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
  };
  if (!resp.ok || (raw.code !== undefined && raw.code !== 0)) {
    throw new Error(`飞书机器人发卡片失败 ${raw.code ?? resp.status}: ${raw.msg ?? JSON.stringify(raw)}`);
  }
}
