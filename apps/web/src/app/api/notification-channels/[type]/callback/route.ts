/**
 * GET /api/notification-channels/[type]/callback — 真实 IM OAuth 回调（飞书 / 企业微信）
 *
 * 用户在 IM 授权页同意后，平台把浏览器重定向到本路由：
 *   GET /callback?code=<auth_code>&state=<state>
 *
 * 流程（按渠道分支）：
 *   - feishu：code 换 user_access_token（authen/v2/oauth/token）→ 获取用户信息（拿 open_id）
 *   - wecom：CorpId+Secret 换全局 access_token → auth/getuserinfo（拿 userid）
 *   然后 completeImOAuth 按 state 反查 pending 会话 → 标记 connected 并持久化
 *
 * 免 RBAC：state（5 分钟 TTL、单次有效）即凭证，IM 平台回调不携带本应用会话。
 * 成功后桌面端轮询 /poll 自动检测到 connected 并关闭弹窗。
 */
import {
  completeImOAuth,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";
import {
  exchangeCodeForToken,
  getFeishuUserInfo,
  getFeishuRedirectUri,
} from "@/lib/server/notification-channels/feishu-oauth";
import {
  getWecomUserByCode,
} from "@/lib/server/notification-channels/wecom-oauth";

const SUPPORTED = ["feishu", "wecom"] as const;
const CHANNEL_NAME: Record<(typeof SUPPORTED)[number], string> = {
  feishu: "飞书",
  wecom: "企业微信",
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function pageHtml(title: string, bodyHtml: string): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", sans-serif;
         background: #0a0a0a; color: #fafafa; display: flex; min-height: 100vh;
         align-items: center; justify-content: center; }
  .card { text-align: center; padding: 2rem 1.5rem; max-width: 22rem; }
  .icon { font-size: 2.5rem; margin-bottom: 0.5rem; }
  h1 { font-size: 1.15rem; margin: 0.4rem 0 0.6rem; }
  p { font-size: 0.85rem; color: #a1a1a1; line-height: 1.6; margin: 0.3rem 0; }
  .muted { font-size: 0.75rem; color: #525252; margin-top: 1rem; }
</style>
</head>
<body><div class="card">${bodyHtml}</div></body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ type: string }> },
) {
  const { type } = await params;
  const url = new URL(req.url);
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";

  if (!SUPPORTED.includes(type as (typeof SUPPORTED)[number])) {
    return pageHtml(
      "授权失败",
      `<div class="icon">⚠️</div><h1>不支持的渠道</h1><p>仅飞书 / 企业微信支持 OAuth 回调</p>`,
    );
  }
  if (!code || !state) {
    return pageHtml(
      "授权失败",
      `<div class="icon">⚠️</div><h1>授权失败</h1><p>回调缺少 code 或 state 参数</p>
       <p class="muted">请回到电脑端重新生成二维码</p>`,
    );
  }

  const name = CHANNEL_NAME[type as (typeof SUPPORTED)[number]];
  try {
    if (type === "wecom") {
      // 企业微信：code 换成员 userid（内部已自动换全局 access_token）
      const userInfo = await getWecomUserByCode(code);
      if (!userInfo.userId) {
        throw new Error("未获取到企业微信成员 userid");
      }
      // 企微无 per-user token：accessToken 存空，后续推送用全局 access_token + touser=userid
      const binding = completeImOAuth(type as NotificationChannelType, state, {
        openId: userInfo.userId,
        accessToken: "",
        name: userInfo.name,
      });
      return pageHtml(
        "授权成功",
        `<div class="icon">✅</div>
         <h1>已连接${binding.displayName ?? name}</h1>
         <p>${userInfo.name ? `你好，${userInfo.name}！` : ""}回到电脑端继续，弹窗会自动关闭</p>
         <p class="muted">将把自动化任务结果推送到你的${name}</p>`,
      );
    }
    // 飞书：code 换 user_access_token → 获取用户信息
    const redirectUri = getFeishuRedirectUri(url.origin);
    const tokenInfo = await exchangeCodeForToken(code, redirectUri);
    const userInfo = await getFeishuUserInfo(tokenInfo.accessToken);
    if (!userInfo.openId) {
      throw new Error("未获取到飞书用户 open_id");
    }
    const binding = completeImOAuth(type as NotificationChannelType, state, {
      openId: userInfo.openId,
      accessToken: tokenInfo.accessToken,
      refreshToken: tokenInfo.refreshToken,
      name: tokenInfo.name || userInfo.name,
    });
    return pageHtml(
      "授权成功",
      `<div class="icon">✅</div>
       <h1>已连接${binding.displayName ?? name}</h1>
       <p>${userInfo.name ? `你好，${userInfo.name}！` : ""}回到电脑端继续，弹窗会自动关闭</p>
       <p class="muted">将把自动化任务结果推送到你的${name}</p>`,
    );
  } catch (err) {
    return pageHtml(
      "授权失败",
      `<div class="icon">⚠️</div>
       <h1>授权失败</h1>
       <p>${err instanceof Error ? err.message : "未知错误"}</p>
       <p class="muted">请回到电脑端重新生成二维码</p>`,
    );
  }
}
