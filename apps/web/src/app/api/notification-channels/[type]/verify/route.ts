/**
 * POST /api/notification-channels/[type]/verify — 邮件 token 验证
 *
 * 入参：{ token: string, email: string }
 * 行为：将 email 渠道标记为 connected，并记录邮箱地址
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { verifyEmail, restorePending } from "@/lib/server/notification-channels/store";
import type { WorkspaceContext } from "@/lib/workspace";
import { z } from "zod";

const VerifySchema = z.object({
  token: z.string().min(1),
  email: z.string().email("请输入有效的邮箱地址"),
});

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    req: Request,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (type !== "email") {
      return ApiResponse.error("仅 email 类型支持该接口", 400);
    }
    const rawBody = await req.json().catch(() => null);
    const parsed = VerifySchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiResponse.error(
        "参数校验失败: " + parsed.error.issues.map((i) => i.message).join("; "),
        400,
      );
    }
    try {
      // 蓝绿/多实例：连接可能由另一实例发起，先从 DB 恢复 pending 会话再验证 token
      await restorePending(ctx.workspaceId);
      const binding = verifyEmail(ctx.workspaceId, "email", parsed.data.token, parsed.data.email);
      return ApiResponse.ok({ status: binding.status, binding });
    } catch (err) {
      return ApiResponse.error(err instanceof Error ? err.message : "验证失败", 400);
    }
  },
  "MEMBER",
);
