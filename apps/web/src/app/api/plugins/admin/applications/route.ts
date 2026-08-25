/**
 * GET /api/plugins/admin/applications
 *  管理端：入驻申请列表（status 过滤：PENDING | APPROVED | REJECTED，缺省返回全部）。
 * POST /api/plugins/admin/applications
 *  提交入驻申请（社区插件 → 精选晋升）。幂等：同 pluginId 已有 PENDING 则 409。
 *
 * 面向对象：仅全局管理员（requireGlobalAdmin）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import {
  listPromotionApplications,
  submitPromotion,
} from "@/lib/server/external-plugin-adapter";

export const GET = withRBAC(
  async (request: Request, _ctx: WorkspaceContext) => {
    try {
      const url = new URL(request.url);
      const status = url.searchParams.get("status") ?? undefined;
      const applications = await listPromotionApplications(status);
      return ApiResponse.ok({ applications });
    } catch (error) {
      return ApiResponse.error(
        error instanceof Error ? error.message : "未知错误",
        500
      );
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true }
);

export const POST = withRBAC(
  async (request: Request, _ctx: WorkspaceContext) => {
    try {
      const body = await request.json();
      const pluginId = String(body?.pluginId || "");
      const name = String(body?.name || "");
      const description = String(body?.description || "");
      const repoUrl = String(body?.repoUrl || "");
      if (!pluginId || !name || !repoUrl) {
        return ApiResponse.error(
          "字段缺失：pluginId / name / repoUrl 必填",
          400
        );
      }
      const application = await submitPromotion({
        pluginId,
        name,
        description,
        repoUrl,
        reason: body?.reason ? String(body.reason) : undefined,
        source: body?.source ? String(body.source) : "community",
        createdBy: _ctx.userId,
      });
      return ApiResponse.ok({ application });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "提交入驻申请失败";
      const status = /已有待审核/.test(msg) ? 409 : 500;
      return ApiResponse.error(msg, status);
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true }
);