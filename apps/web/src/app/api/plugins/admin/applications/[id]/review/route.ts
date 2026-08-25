/**
 * POST /api/plugins/admin/applications/[id]/review
 *  审核入驻申请：{ approve: boolean, introZh?, capabilities?, tags?,
 *   category?, icon?, reviewNote? }
 *  approve=true → 晋升为精选（upsert CuratedPlugin，立即变为 trusted 并可安装）。
 *  approve=false → 驳回。
 *
 * 面向对象：仅全局管理员（requireGlobalAdmin）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { createAuditEntry, actorFromSession } from "@/lib/server/audit";
import { reviewPromotion } from "@/lib/server/external-plugin-adapter";

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession();
  try {
    const id =
      new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
    const body = await request.json();
    if (!id) return ApiResponse.error("缺少申请 id", 400);
    if (typeof body?.approve !== "boolean") {
      return ApiResponse.error("approve 布尔字段必填", 400);
    }
    if (body.approve && !body.introZh) {
      return ApiResponse.error("批准入驻需填写中文介绍 introZh", 400);
    }

    const result = await reviewPromotion(id, {
      approve: body.approve,
      introZh: body.approve ? String(body.introZh) : undefined,
      capabilities: Array.isArray(body?.capabilities)
        ? body.capabilities.map(String)
        : undefined,
      tags: Array.isArray(body?.tags) ? body.tags.map(String) : undefined,
      category: body.category ? String(body.category) : undefined,
      icon: body.icon ? String(body.icon) : undefined,
      reviewNote: body.reviewNote ? String(body.reviewNote) : undefined,
      reviewedBy: actor,
    });

    await createAuditEntry({
      actor,
      action: body.approve ? "plugin.promotion.approve" : "plugin.promotion.reject",
      targetType: "pluginPromotionApplication",
      targetId: id,
      detail: body.approve
        ? `批准入驻申请，晋升为精选: ${result.pluginId}`
        : `驳回入驻申请: ${result.pluginId}${body.reviewNote ? `（${body.reviewNote}）` : ""}`,
      riskLevel: body.approve ? "medium" : "low",
      workspaceId: ctx.workspaceId,
      automationLevel: "L2",
      triggeredBy: "user",
    });

    return ApiResponse.ok(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "审核失败";
    const status = /已审核|不存在/.test(msg) ? 404 : 500;
    return ApiResponse.error(msg, status);
  }
}, "ADMIN", { requireGlobalAdmin: true });