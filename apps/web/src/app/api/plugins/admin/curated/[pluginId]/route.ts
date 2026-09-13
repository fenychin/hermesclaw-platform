/**
 * DELETE /api/plugins/admin/curated/[pluginId]
 *  从精选剔除（archiveCurated → status=archived 覆盖同名 seed）。
 *
 * 面向对象：仅全局管理员（requireGlobalAdmin）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { archiveCurated } from "@/lib/server/external-plugin-adapter";

export const DELETE = withRBAC(
  async (request: Request, _ctx: WorkspaceContext) => {
    try {
      const pluginId =
        new URL(request.url).pathname.split("/").filter(Boolean).pop() ?? "";
      if (!pluginId) return ApiResponse.error("缺少外部技能 id", 400);
      const result = await archiveCurated(pluginId);
      return ApiResponse.ok(result);
    } catch (error) {
      return ApiResponse.error(
        error instanceof Error ? error.message : "归档精选技能失败",
        500
      );
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true }
);