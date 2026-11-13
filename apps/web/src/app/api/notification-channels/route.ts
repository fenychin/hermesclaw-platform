/**
 * GET /api/notification-channels — 列出当前 workspace 全部通知渠道
 *
 * v3.00.20.02-beta：自动化页面顶部"通知渠道"状态条使用
 * v3.00.27 凭据脱敏：绑定对象内含飞书 OAuth 的 accessToken/refreshToken（服务端
 * 推送专用）与 pendingToken（授权中间态凭证），绝不下发浏览器——此处白名单
 * 序列化，仅保留展示/配置所需字段（§6.7 对话与接口输出凭据防泄漏）。
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { ensureLoaded, listBindings } from "@/lib/server/notification-channels/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = withRBAC(async (_req, ctx) => {
  // 冷启动后先从 DB 恢复 connected 态（幂等，进程生命周期内只读一次）
  await ensureLoaded(ctx.workspaceId);
  const channels = listBindings(ctx.workspaceId).map((b) => ({
    type: b.type,
    status: b.status,
    displayName: b.displayName,
    email: b.email,
    webhookUrl: b.webhookUrl,
    channelTarget: b.channelTarget,
    externalId: b.externalId,
    connectedAt: b.connectedAt,
  }));
  return ApiResponse.ok({ channels });
}, "VIEWER");
