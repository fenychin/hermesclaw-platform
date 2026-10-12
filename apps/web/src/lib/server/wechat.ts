import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";

// ============================================================
// 微信扫码登录（决策 2A：当前 mock 通道，真实资质到位后仅改环境变量）
//
// 状态机（WechatLoginState）：PENDING → CONFIRMED → CONSUMED
// - mock：登录页展示本地二维码，开发环境点「模拟扫码确认」推进状态
// - real：页面打开 open.weixin.qq.com qrconnect 扫码，
//         回调 /api/auth/wechat/callback 推进状态
//
// 邀约制约束（决策 3A）：微信仅作为已邀约账户的替代登录凭证，
// 未绑定账户 fail-closed（与 Google OAuth oauth-invite-only 同策略），
// 绑定入口仅在已登录的设置页开放。
//
// 环境变量：
//   WECHAT_PROVIDER=mock | wechat
//   WECHAT_CLIENT_ID / WECHAT_CLIENT_SECRET   （真实通道）
//   WECHAT_REDIRECT_URI                       （默认 {origin}/api/auth/wechat/callback）
// ============================================================

export type WechatMode = "login" | "bind";

const STATE_TTL_MS = 5 * 60 * 1000;

export interface WechatProfile {
  unionId: string;
  openId: string;
  nickname?: string;
  avatar?: string;
}

export function isWechatConfigured(): boolean {
  const id = process.env.WECHAT_CLIENT_ID;
  const secret = process.env.WECHAT_CLIENT_SECRET;
  return !!id && !!secret && id.length > 0 && secret.length > 0;
}

/** mock = 显式 WECHAT_PROVIDER=mock，或未配置真实通道且非生产环境 */
export function isWechatMock(): boolean {
  // 生产环境硬门禁：mock 通道绝不生效（防止误配 WECHAT_PROVIDER=mock 打开无认证确认后门）
  if (process.env.NODE_ENV === "production") return false;
  if (process.env.WECHAT_PROVIDER === "wechat" && isWechatConfigured()) return false;
  if (process.env.WECHAT_PROVIDER === "mock") return true;
  return !isWechatConfigured();
}

/** 创建扫码状态（5 分钟有效，state 为 CSRF 防护随机串） */
export async function createWechatLoginState(mode: WechatMode, ip?: string) {
  return prisma.wechatLoginState.create({
    data: {
      state: randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
      mode,
      status: "PENDING",
      ip: ip ?? null,
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    },
  });
}

/** 真实通道：构造微信开放平台 qrconnect 扫码地址 */
export function buildWechatQrConnectUrl(redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    appid: process.env.WECHAT_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "snsapi_login",
    state,
  });
  return `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}#wechat_redirect`;
}

/** 真实通道：code 换取用户身份（sns/oauth2/access_token） */
export async function exchangeWechatCode(code: string): Promise<WechatProfile> {
  const params = new URLSearchParams({
    appid: process.env.WECHAT_CLIENT_ID ?? "",
    secret: process.env.WECHAT_CLIENT_SECRET ?? "",
    code,
    grant_type: "authorization_code",
  });
  const res = await fetch(`https://api.weixin.qq.com/sns/oauth2/access_token?${params.toString()}`);
  const data = await res.json();
  if (!data.openid || data.errcode) {
    throw new Error(`微信授权失败: ${data.errcode ?? "unknown"} ${data.errmsg ?? ""}`);
  }
  return {
    // 未绑定开放平台时微信不返回 unionid，回退 openId 作为绑定键
    unionId: data.unionid ?? data.openid,
    openId: data.openid,
    nickname: data.nickname,
    avatar: data.headimgurl,
  };
}

// mock 通道使用固定身份：保证「设置页绑定 → 退出 → 扫码登录」联调链路可复现
// （若每次扫码生成随机身份，绑定后的扫码登录将永远匹配不到账户）
const MOCK_UNION_ID = "mock-union-dev-fixed";
const MOCK_OPEN_ID = "mock-open-dev-fixed";

/** mock 通道：模拟扫码确认（仅 mock 模式可用），写入固定模拟微信身份 */
export async function confirmMockScan(state: string): Promise<boolean> {
  if (!isWechatMock()) return false;
  const result = await prisma.wechatLoginState.updateMany({
    where: {
      state,
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
    data: {
      status: "CONFIRMED",
      unionId: MOCK_UNION_ID,
      openId: MOCK_OPEN_ID,
      nickname: "微信用户（模拟）",
      avatar: null,
    },
  });
  return result.count > 0;
}

/** 按微信身份查找已绑定账户（unionId 优先） */
export function findUserByWechat(unionId: string, openId: string) {
  return prisma.user.findFirst({
    where: {
      OR: [{ wechatUnionId: unionId }, { wechatOpenId: openId }],
    },
  });
}

/** 状态行是否已过期（惰性判定） */
export function isWechatStateExpired(expiresAt: Date): boolean {
  return expiresAt.getTime() <= Date.now();
}
