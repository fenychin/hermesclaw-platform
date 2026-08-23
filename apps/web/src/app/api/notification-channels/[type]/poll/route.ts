/**
 * POST /api/notification-channels/[type]/poll — 轮询 IM 扫码状态
 *
 * 简化实现：当前仅返回 pending 状态（前端维持二维码显示）
 * 真实环境需对接 IM 平台回调或轮询其 OAuth API
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  pollPending,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";
import type { WorkspaceContext } from "@/lib/workspace";

const SUPPORTED: NotificationChannelType[] = ["feishu", "wecom"];

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (!SUPPORTED.includes(type as NotificationChannelType)) {
      return ApiResponse.error("仅 IM 类型支持轮询", 400);
    }
    const { status, binding } = pollPending(ctx.workspaceId, type as NotificationChannelType);
    return ApiResponse.ok({ status, binding });
  },
  "VIEWER",
);
