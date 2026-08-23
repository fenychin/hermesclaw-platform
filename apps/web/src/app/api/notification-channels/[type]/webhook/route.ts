/**
 * POST /api/notification-channels/[type]/webhook — 保存 Webhook URL
 *
 * 入参：{ url: string }
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { saveWebhook } from "@/lib/server/notification-channels/store";
import type { WorkspaceContext } from "@/lib/workspace";
import { z } from "zod";

const WebhookSchema = z.object({
  url: z.string().url("请输入合法的 URL（需以 http/https 开头）"),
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
    if (type !== "webhook") {
      return ApiResponse.error("仅 webhook 类型支持该接口", 400);
    }
    const rawBody = await req.json().catch(() => null);
    const parsed = WebhookSchema.safeParse(rawBody);
    if (!parsed.success) {
      return ApiResponse.error(
        "参数校验失败: " + parsed.error.issues.map((i) => i.message).join("; "),
        400,
      );
    }
    const binding = saveWebhook(ctx.workspaceId, parsed.data.url);
    return ApiResponse.ok({ status: binding.status, binding });
  },
  "MEMBER",
);
