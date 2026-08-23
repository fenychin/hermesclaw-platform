/**
 * DELETE /api/notification-channels/[type] — 断开渠道连接
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  disconnect,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";
import type { WorkspaceContext } from "@/lib/workspace";

const SUPPORTED: NotificationChannelType[] = ["email", "webhook", "feishu", "wecom"];

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const DELETE = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    _req: Request,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (!SUPPORTED.includes(type as NotificationChannelType)) {
      return ApiResponse.error("不支持的渠道类型", 400);
    }
    const binding = disconnect(ctx.workspaceId, type as NotificationChannelType);
    return ApiResponse.ok({ status: binding.status, binding });
  },
  "MEMBER",
);
