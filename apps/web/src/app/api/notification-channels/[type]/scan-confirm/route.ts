/**
 * GET/POST /api/notification-channels/[type]/scan-confirm — IM 扫码确认页
 *
 * 手机扫二维码后打开的轻量确认页（脱离主应用 React 树，纯 HTML）：
 *   GET  → 展示"确认授权"按钮页
 *   POST → confirmScan 标记 connected，返回成功页（桌面端轮询自动检测到并关弹窗）
 *
 * 免 RBAC：手机浏览器没有 workspace 会话，scanToken（5 分钟 TTL、单次有效）即凭证。
 * 颜色为独立 HTML 页内联样式，不经过 design token 系统（脱离 React 渲染树，属合理例外）。
 */
import {
  confirmScan,
  restoreAllPending,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";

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
  button { margin-top: 1.2rem; width: 100%; padding: 0.7rem 1rem; font-size: 0.95rem;
           border: 0; border-radius: 8px; background: #fafafa; color: #0a0a0a;
           font-weight: 600; cursor: pointer; }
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
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!SUPPORTED.includes(type as (typeof SUPPORTED)[number]) || !token) {
    return pageHtml(
      "链接无效",
      `<div class="icon">⚠️</div><h1>链接无效</h1><p>请回到电脑端重新扫码</p>`,
    );
  }
  const name = CHANNEL_NAME[type as (typeof SUPPORTED)[number]];
  return pageHtml(
    `连接${name}`,
    `<div class="icon">🔗</div>
     <h1>连接${name}</h1>
     <p>确认把自动化任务的结果推送到你的${name}</p>
     <form method="POST" action="?token=${encodeURIComponent(token)}">
       <button type="submit">确认授权</button>
     </form>
     <p class="muted">确认后回到电脑端即可，弹窗会自动关闭</p>`,
  );
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ type: string }> },
) {
  const { type } = await params;
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!SUPPORTED.includes(type as (typeof SUPPORTED)[number]) || !token) {
    return pageHtml(
      "链接无效",
      `<div class="icon">⚠️</div><h1>链接无效</h1><p>请回到电脑端重新扫码</p>`,
    );
  }
  const name = CHANNEL_NAME[type as (typeof SUPPORTED)[number]];
  try {
    // 蓝绿/多实例：扫码确认请求可能落到与发起授权不同的实例，先从 DB 恢复 pending 会话
    await restoreAllPending();
    const binding = confirmScan(type as NotificationChannelType, token);
    return pageHtml(
      "授权成功",
      `<div class="icon">✅</div>
       <h1>已连接${binding.displayName ?? name}</h1>
       <p>回到电脑端继续，弹窗会自动关闭</p>`,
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
