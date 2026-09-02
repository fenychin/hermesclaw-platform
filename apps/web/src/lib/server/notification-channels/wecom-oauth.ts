/**
 * 企业微信开放平台 OAuth 帮助模块（v3.00.21.03-beta）
 *
 * 用途：通知渠道「企业微信扫码授权」真实接入企业微信「企业微信登录」OAuth。
 *
 * 流程（与飞书不同，企微扫码登录不签发 per-user token）：
 *   1. 构造扫码链接（二维码内容）：open.work.weixin.qq.com/wwopen/sso/qrConnect
 *      （appid=CorpId&agentid=AgentId&redirect_uri=回调&state=随机串）
 *   2. 用户用企业微信 App 扫码确认后，浏览器重定向到 redirect_uri?code=CODE&state=STATE
 *   3. 用 CorpId+Secret 换企业全局 access_token（gettoken，7200s 有效期，进程内缓存）
 *   4. 用 access_token + code 换用户身份（auth/getuserinfo → userid；企业成员才有 userid）
 *   5. 可选：user/get 拿成员姓名（displayName 展示）
 *   6. 后续推送：用全局 access_token + touser=userid 调 message/send 发应用消息
 *
 * 说明：本模块仅服务端使用（import "server-only"），token 不会泄漏到客户端 bundle。
 */
import "server-only";

const WECOM_AUTHORIZE_URL = "https://open.work.weixin.qq.com/wwopen/sso/qrConnect";
const WECOM_GETTOKEN_URL = "https://qyapi.weixin.qq.com/cgi-bin/gettoken";
const WECOM_GETUSERINFO_URL = "https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo";
const WECOM_USER_GET_URL = "https://qyapi.weixin.qq.com/cgi-bin/user/get";
const WECOM_MESSAGE_SEND_URL = "https://qyapi.weixin.qq.com/cgi-bin/message/send";

/** 企微 access_token 有效期 7200s，官方要求缓存复用（避免频繁调用 gettoken 被限流） */
const TOKEN_TTL_MS = 7_000 * 1000;

export interface WecomOAuthConfig {
  corpId: string;
  agentId: string;
  secret: string;
  /** 重定向 URL（与企微后台可信域名一致）；缺省由 origin + /callback 派生 */
  redirectUri?: string;
}

/** 读取企业微信 OAuth 配置；未配置 CorpId/AgentId/Secret 返回 null（触发降级到自建确认页） */
export function getWecomOAuthConfig(): WecomOAuthConfig | null {
  const corpId = process.env.WECOM_CORP_ID?.trim();
  const agentId = process.env.WECOM_AGENT_ID?.trim();
  const secret = process.env.WECOM_SECRET?.trim();
  if (!corpId || !agentId || !secret) return null;
  return {
    corpId,
    agentId,
    secret,
    redirectUri: process.env.WECOM_REDIRECT_URI?.trim() || undefined,
  };
}

/** 是否已配置企业微信 OAuth（决定 connect 返回真实授权 URL 还是自建确认页） */
export function isWecomOAuthConfigured(): boolean {
  return getWecomOAuthConfig() !== null;
}

/** 计算企业微信授权回调 URL：优先 WECOM_REDIRECT_URI，否则 origin + /callback */
export function getWecomRedirectUri(origin: string): string {
  const cfg = getWecomOAuthConfig();
  if (cfg?.redirectUri) return cfg.redirectUri;
  return `${origin}/api/notification-channels/wecom/callback`;
}

/**
 * 构造企业微信扫码登录 URL（作为二维码内容）。
 *
 * 注意：qrConnect 的 appid 参数填的是 CorpId（企业微信登录接口约定），
 * agentid 填自建应用 AgentId；redirect_uri 必须 URL 编码，且域名须通过企微可信域名校验。
 */
export function buildWecomAuthorizeUrl(params: { redirectUri: string; state: string }): string {
  const cfg = getWecomOAuthConfig();
  if (!cfg) throw new Error("企业微信 OAuth 未配置 WECOM_CORP_ID/WECOM_AGENT_ID/WECOM_SECRET");
  const qs = new URLSearchParams({
    appid: cfg.corpId,
    agentid: cfg.agentId,
    redirect_uri: params.redirectUri,
    state: params.state,
  });
  return `${WECOM_AUTHORIZE_URL}?${qs.toString()}`;
}

/**
 * 用 CorpId + Secret 换取企业全局 access_token（进程内缓存 7000s）。
 * 企微 access_token 是企业级凭证（非用户级），扫码授权链路与后续应用消息发送共用。
 */
export async function getWecomAccessToken(): Promise<string> {
  const cfg = getWecomOAuthConfig();
  if (!cfg) throw new Error("企业微信 OAuth 未配置 WECOM_CORP_ID/WECOM_AGENT_ID/WECOM_SECRET");
  const cached = wecomTokenCache();
  if (cached.token && Date.now() < cached.expiresAt) return cached.token;

  const url = new URL(WECOM_GETTOKEN_URL);
  url.searchParams.set("corpid", cfg.corpId);
  url.searchParams.set("corpsecret", cfg.secret);
  const resp = await fetch(url.toString());
  const raw = (await resp.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    access_token?: string;
    expires_in?: number;
  };
  if (raw.errcode !== 0 || !raw.access_token) {
    throw new Error(
      `企业微信获取 access_token 失败 ${raw.errcode ?? resp.status}: ${raw.errmsg ?? JSON.stringify(raw)}`,
    );
  }
  cached.token = raw.access_token;
  cached.expiresAt = Date.now() + TOKEN_TTL_MS;
  return raw.access_token;
}

export interface WecomUserInfo {
  /** 企业成员 userid（扫码授权的核心标识；非企业成员只有 openid，无法收应用消息） */
  userId?: string;
  openId?: string;
  name?: string;
  avatarUrl?: string;
}

/**
 * 用 OAuth code 换取用户身份。
 *
 * auth/getuserinfo 对「已加入企业成员」返回 userid（应用消息 touser 用）；
 * 对「未加入企业用户」仅返回 openid（无法接收自建应用消息，属异常场景，上层应报错）。
 * 若拿到 userid 再调 user/get 补全姓名用于展示。
 */
export async function getWecomUserByCode(code: string): Promise<WecomUserInfo> {
  const token = await getWecomAccessToken();
  const url = new URL(WECOM_GETUSERINFO_URL);
  url.searchParams.set("access_token", token);
  url.searchParams.set("code", code);
  const resp = await fetch(url.toString());
  const raw = (await resp.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    userid?: string;
    openid?: string;
  };
  if (raw.errcode !== 0) {
    throw new Error(
      `企业微信获取用户身份失败 ${raw.errcode ?? resp.status}: ${raw.errmsg ?? JSON.stringify(raw)}`,
    );
  }
  if (!raw.userid) {
    throw new Error(
      "未获取到企业成员 userid（openid-only）：请确认扫码账号已加入本企业通讯录",
    );
  }
  const info: WecomUserInfo = { userId: raw.userid, openId: raw.openid };
  // 补全成员姓名（仅用于 displayName 展示；失败不影响授权流程）
  try {
    const u = await getWecomUserDetail(raw.userid);
    info.name = u.name;
    info.avatarUrl = u.avatarUrl;
  } catch {
    // 忽略姓名获取失败
  }
  return info;
}

/** 获取企业成员详情（姓名/头像，displayName 展示用） */
export async function getWecomUserDetail(userId: string): Promise<WecomUserInfo> {
  const token = await getWecomAccessToken();
  const url = new URL(WECOM_USER_GET_URL);
  url.searchParams.set("access_token", token);
  url.searchParams.set("userid", userId);
  const resp = await fetch(url.toString());
  const raw = (await resp.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    name?: string;
    avatar?: string;
  };
  if (raw.errcode !== 0) {
    throw new Error(
      `企业微信获取成员详情失败 ${raw.errcode ?? resp.status}: ${raw.errmsg ?? JSON.stringify(raw)}`,
    );
  }
  return { name: raw.name, avatarUrl: raw.avatar };
}

/**
 * 用企业全局 access_token 给成员 userid 发送应用文本消息（message/send）。
 *
 * 前置条件：
 *   - 自建应用（agentid）已配置「企业微信授权回调域名」可信域名通过校验
 *   - 目标成员在该应用的可见范围内（企微后台「应用可见范围」含该成员）
 *   - touser 为成员 userid（扫码登录获取）
 */
export async function sendWecomAppMessage(params: { userId: string; text: string }): Promise<void> {
  const cfg = getWecomOAuthConfig();
  if (!cfg) throw new Error("企业微信 OAuth 未配置 WECOM_CORP_ID/WECOM_AGENT_ID/WECOM_SECRET");
  const token = await getWecomAccessToken();
  const resp = await fetch(`${WECOM_MESSAGE_SEND_URL}?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      touser: params.userId,
      msgtype: "text",
      agentid: Number(cfg.agentId),
      text: { content: params.text },
      safe: 0,
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    invaliduser?: string;
  };
  if (raw.errcode !== 0) {
    throw new Error(
      `企业微信发送应用消息失败 ${raw.errcode ?? resp.status}: ${raw.errmsg ?? JSON.stringify(raw)}`,
    );
  }
}

export async function sendWecomAppMarkdown(params: { userId: string; markdown: string }): Promise<void> {
  const cfg = getWecomOAuthConfig();
  if (!cfg) throw new Error("企业微信 OAuth 未配置 WECOM_CORP_ID/WECOM_AGENT_ID/WECOM_SECRET");
  const token = await getWecomAccessToken();
  const resp = await fetch(`${WECOM_MESSAGE_SEND_URL}?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      touser: params.userId,
      msgtype: "markdown",
      agentid: Number(cfg.agentId),
      markdown: { content: params.markdown },
    }),
  });
  const raw = (await resp.json().catch(() => ({}))) as {
    errcode?: number;
    errmsg?: string;
    invaliduser?: string;
  };
  if (raw.errcode !== 0) {
    throw new Error(
      `企业微信发送 markdown 应用消息失败 ${raw.errcode ?? resp.status}: ${raw.errmsg ?? JSON.stringify(raw)}`,
    );
  }
}

// ============================================================
// access_token 进程内缓存（企微要求缓存，避免高频 gettoken）
// ============================================================

interface WecomTokenCache {
  token: string | null;
  expiresAt: number;
}

declare global {
  var __wecomTokenCache: WecomTokenCache | undefined;
}

function wecomTokenCache(): WecomTokenCache {
  return (globalThis.__wecomTokenCache ??= { token: null, expiresAt: 0 });
}
