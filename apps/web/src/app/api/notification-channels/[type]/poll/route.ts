/**
 * POST /api/notification-channels/[type]/poll — 轮询 IM 扫码状态
 *
 * 返回 pending 状态（前端维持二维码显示）或 connected（扫码回调已完成）。
 * 蓝绿/多实例：授权可能由另一实例发起（内存无 pending），先从 DB 恢复再读。
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  pollPending,
  restorePending,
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
    await restorePending(ctx.workspaceId);
    const { status, binding } = pollPending(ctx.workspaceId, type as NotificationChannelType);
    return ApiResponse.ok({ status, binding });
  },
  "VIEWER",
);
