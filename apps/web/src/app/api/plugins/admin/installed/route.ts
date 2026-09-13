/**
 * GET /api/plugins/admin/installed
 *  全局已安装外部技能总览（跨工作空间，按安装时间倒序，上限兜底）。
 *
 * 面向对象：仅全局管理员（requireGlobalAdmin）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { listAllInstalledExternal } from "@/lib/server/external-plugin-adapter";

export const GET = withRBAC(
  async (request: Request, _ctx: WorkspaceContext) => {
    try {
      const url = new URL(request.url);
      const parsed = Number(url.searchParams.get("limit") ?? "500");
      const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 1000) : 500;
      const installed = await listAllInstalledExternal(limit);
      return ApiResponse.ok({ installed, count: installed.length });
    } catch (error) {
      return ApiResponse.error(
        error instanceof Error ? error.message : "获取已安装外部技能总览失败",
        500
      );
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true }
);