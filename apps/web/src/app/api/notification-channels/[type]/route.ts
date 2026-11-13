/**
 * POST /api/notification-channels/[type] — 保存直连型渠道配置
 * DELETE /api/notification-channels/[type] — 断开任意通知渠道
 *
 * POST 当前仅支持 openclaw：保存 { channel, target }（OpenClaw 渠道类型 + 投递目标）。
 * webhook 走 /webhook 子路由（历史约定），IM/email 走 connect 轮询/验证流程。
 *
 * v3.00.27 闭环修复：此前路由只导出 POST，前端「断开连接」按钮发的 DELETE 请求
 * 被 Next.js 以 405 Method Not Allowed 拒绝，已连接渠道请进不出（用户投诉）。
 */
import { z } from "zod";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  disconnect,
  ensureLoaded,
  normalizeWhatsappTarget,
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

const DISCONNECTABLE: NotificationChannelType[] = [
  "email",
  "webhook",
  "feishu",
  "wecom",
  "openclaw",
];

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
    // v3.00.27：目标归一化为 E.164——缺国家区号的目标（如本机号 18578793222）会被
    // 网关拼成错误 JID 静默丢失（WS 仍返回成功，无法察觉）。
    let normalizedTarget: string = parsed.data.target;
    if (parsed.data.channel === "whatsapp") {
      const target = parsed.data.target.replace(/[\s-]/g, "");
      if (!/^\+?[1-9]\d{6,14}$/.test(target)) {
        return ApiResponse.error(
          "WhatsApp 投递目标必须是手机号，建议使用 E.164 国际格式（如 +14155238886）",
          400,
        );
      }
      // v3.00.27：号码从已接入账号的加密凭据读取（credentials.phone），未接入/
      // disabled 一律 409，不写假 connected
      const { resolveChannelCredentials } = await import("@/lib/server/im/channel-accounts");
      const credentials = await resolveChannelCredentials(ctx.workspaceId, "whatsapp");
      if (!credentials) {
        return ApiResponse.error(
          "WhatsApp 尚未在本工作区「设置 → IM 渠道」接入，请先扫码连接后再保存投递目标",
          409,
        );
      }
      const normalized = normalizeWhatsappTarget(
        target,
        typeof credentials.phone === "string" ? credentials.phone : null,
      );
      if (!normalized) {
        return ApiResponse.error(
          "WhatsApp 投递目标必须为 E.164 国际格式（含国家区号，如 +8618578793222）；发给自己可直接填本机号，系统会自动补全区号",
          400,
        );
      }
      normalizedTarget = normalized;
    }

    const binding = saveOpenClaw(
      ctx.workspaceId,
      parsed.data.channel,
      normalizedTarget,
    );
    return ApiResponse.ok({ status: binding.status, binding });
  },
  "MEMBER",
);

/**
 * DELETE /api/notification-channels/[type] — 断开通知渠道（v3.00.27 闭环修复）
 *
 * 前端「断开连接」按钮的唯一入口。断开同时清空 pending 会话并写穿透 DB
 * （store.disconnect），webhook 类型附带清理 WorkspaceSettings.webhookUrl。
 */
export const DELETE = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    _req,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (!DISCONNECTABLE.includes(type as NotificationChannelType)) {
      return ApiResponse.error("不支持的渠道类型", 400);
    }
    // 冷启动后先从 DB 恢复 connected 态，避免「断开一个本实例未加载的渠道」空操作
    await ensureLoaded(ctx.workspaceId);
    disconnect(ctx.workspaceId, type as NotificationChannelType);
    return ApiResponse.ok({ type, status: "disconnected" });
  },
  "MEMBER",
);
