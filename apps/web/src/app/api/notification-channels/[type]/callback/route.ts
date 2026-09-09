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
 *
 * 安全（2026-09 部署前加固）：昵称/异常消息等一切动态字段在拼入 HTML 前统一转义，
 * 防止反射型 HTML 注入（OAuth 提供方返回内容与异常信息均视为不可信输入）。
 */
import {
  completeImOAuth,
  restoreAllPending,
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
import { activateBindingFromOAuth, BindCodeError } from "@/lib/server/im/binding-codes";
import { logger } from "@/lib/logger";

const SUPPORTED = ["feishu", "wecom"] as const;
const CHANNEL_NAME: Record<(typeof SUPPORTED)[number], string> = {
  feishu: "飞书",
  wecom: "企业微信",
};

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** HTML 转义（回调页所有动态字段出库前必经） */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pageHtml(title: string, bodyHtml: string): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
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
    // 蓝绿/多实例：扫码回调可能落到与发起授权不同的实例（primary/backup failover），
    // pending 会话在那一实例的内存里没有 —— 先从 DB 恢复，否则 state 反查必然失败。
    await restoreAllPending();
    if (type === "wecom") {
      // 企业微信：code 换成员 userid（内部已自动换全局 access_token）
      const userInfo = await getWecomUserByCode(code);
      if (!userInfo.userId) {
        throw new Error("未获取到企业微信成员 userid");
      }
      // 企微无 per-user token：accessToken 存空，后续推送用全局 access_token + touser=userid
      return await finishOAuth({
        type: "wecom",
        state,
        openId: userInfo.userId,
        accessToken: "",
        platformName: userInfo.name,
        channelName: name,
      });
    }
    // 飞书：code 换 user_access_token → 获取用户信息
    const redirectUri = getFeishuRedirectUri(url.origin);
    const tokenInfo = await exchangeCodeForToken(code, redirectUri);
    const userInfo = await getFeishuUserInfo(tokenInfo.accessToken);
    if (!userInfo.openId) {
      throw new Error("未获取到飞书用户 open_id");
    }
    return await finishOAuth({
      type: "feishu",
      state,
      openId: userInfo.openId,
      accessToken: tokenInfo.accessToken,
      refreshToken: tokenInfo.refreshToken,
      platformName: tokenInfo.name || userInfo.name,
      channelName: name,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "未知错误";
    return pageHtml(
      "授权失败",
      `<div class="icon">⚠️</div>
       <h1>授权失败</h1>
       <p>${escapeHtml(message)}</p>
       <p class="muted">请回到电脑端重新生成二维码</p>`,
    );
  }
}

/** OAuth 连接成功后的收尾：按 pending 会话记录的发起人自动激活 IM 用户绑定（免绑定码），并生成结果页 */
async function finishOAuth(input: {
  type: "feishu" | "wecom";
  state: string;
  openId: string;
  accessToken: string;
  refreshToken?: string;
  platformName?: string | null;
  channelName: string;
}): Promise<Response> {
  const result = completeImOAuth(input.type as NotificationChannelType, input.state, {
    openId: input.openId,
    accessToken: input.accessToken,
    refreshToken: input.refreshToken,
    name: input.platformName ?? undefined,
  });
  const displayName = escapeHtml(result.displayName ?? input.channelName);
  const greet = input.platformName ? `你好，${escapeHtml(input.platformName)}！` : "";
  let bindLine: string;
  if (result.initiatorUserId) {
    try {
      await activateBindingFromOAuth({
        workspaceId: result.workspaceId,
        userId: result.initiatorUserId,
        workspaceRole: result.initiatorRole ?? "MEMBER",
        channel: input.type,
        platformUserId: input.openId,
        platformName: input.platformName,
      });
      bindLine = `<p>已自动绑定，现在可以直接在${escapeHtml(input.channelName)}里对话互动</p>`;
    } catch (err) {
      if (err instanceof BindCodeError && err.code === "ALREADY_BOUND") {
        bindLine = `<p>该${escapeHtml(input.channelName)}账号已绑定其他用户，如需改绑请先在电脑端解绑</p>`;
      } else {
        logger.warn("[notification-channels] OAuth 自动绑定失败", {
          workspaceId: result.workspaceId,
          channel: input.type,
          error: err instanceof Error ? err.message : String(err),
        });
        bindLine = `<p class="muted">自动绑定未完成，请在电脑端使用绑定码手动绑定</p>`;
      }
    }
  } else {
    bindLine = `<p class="muted">如需 IM 互动绑定，请回到电脑端重新扫码或使用绑定码</p>`;
  }
  return pageHtml(
    "授权成功",
    `<div class="icon">✅</div>
     <h1>已连接${displayName}</h1>
     <p>${greet}回到电脑端继续，弹窗会自动关闭</p>
     ${bindLine}
     <p class="muted">将把自动化任务结果推送到你的${escapeHtml(input.channelName)}</p>`,
  );
}
