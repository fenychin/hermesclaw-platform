/**
 * POST /api/notification-channels/[type] — 保存直连型渠道配置
 *
 * 当前仅支持 openclaw：保存 { channel, target }（OpenClaw 渠道类型 + 投递目标）。
 * webhook 走 /webhook 子路由（历史约定），IM/email 走 connect 轮询/验证流程。
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  saveOpenClaw,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";
import type { WorkspaceContext } from "@/lib/workspace";

const OpenClawSaveSchema = z.object({
  channel: z
    .string()
    .min(1)
    .regex(/^[a-z][a-z0-9_-]*$/i, "渠道类型格式不合法"),
  target: z.string().min(1, "请填写投递目标"),
});

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SAVEABLE: NotificationChannelType[] = ["openclaw"];

export const POST = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    req: Request,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (!SAVEABLE.includes(type as NotificationChannelType)) {
      return ApiResponse.error("该渠道类型不支持直接保存，请使用对应的连接流程", 400);
    }
    const rawBody = await req.json().catch(() => null);
    const parsed = OpenClawSaveSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiResponse.error(
        "参数校验失败: " + parsed.error.issues.map((i) => i.message).join("; "),
        400,
      );
    }
    // 2026-11-11：WhatsApp 投递必须建立在真实 IM 渠道接入之上，否则会写入
    // 「已连接」假状态，任务通知必然失败（用户反馈：自动化页填手机号即显示连接）。
    if (parsed.data.channel === "whatsapp") {
      const target = parsed.data.target.replace(/[\s-]/g, "");
      if (!/^\+?[1-9]\d{6,14}$/.test(target)) {
        return ApiResponse.error("WhatsApp 投递目标必须是 E.164 手机号（如 +14155238886）", 400);
      }
      const account = await prisma.imChannelAccount.findUnique({
        where: {
          workspaceId_channel_purpose: {
            workspaceId: ctx.workspaceId,
            channel: "whatsapp",
            purpose: "personal",
          },
        },
        select: { enabled: true },
      });
      if (!account?.enabled) {
        return ApiResponse.error(
          "WhatsApp 尚未在本工作区「设置 → IM 渠道」接入，请先扫码连接后再保存投递目标",
          409,
        );
      }
    }

    const binding = saveOpenClaw(
      ctx.workspaceId,
      parsed.data.channel,
      parsed.data.target,
    );
    return ApiResponse.ok({ status: binding.status, binding });
  },
  "MEMBER",
);
