/**
 * GET  /api/plugins/admin/curated
 *  管理端精选清单（seed + DB 覆盖层，含 dbStatus: seed | active | archived）。
 * POST /api/plugins/admin/curated
 *  新增/覆盖精选插件（status=active；同名覆盖 seed 或既有 DB 记录）。
 *
 * 面向对象：仅全局管理员（requireGlobalAdmin）。
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import {
  listCuratedManaged,
  upsertCurated,
  type CuratedPluginInput,
} from "@/lib/server/external-plugin-adapter";

export const GET = withRBAC(
  async (_request: Request, _ctx: WorkspaceContext) => {
    try {
      const curated = await listCuratedManaged();
      return ApiResponse.ok({ curated });
    } catch (error) {
      return ApiResponse.error(
        error instanceof Error ? error.message : "获取精选清单失败",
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
      const pluginId = String(body?.pluginId || "").trim();
      const name = String(body?.name || "").trim();
      const description = String(body?.description || "").trim();
      const introZh = String(body?.introZh || "").trim();
      const repoUrl = String(body?.repoUrl || "").trim();
      if (!pluginId || !name || !repoUrl) {
        return ApiResponse.error(
          "字段缺失：pluginId / name / repoUrl 必填",
          400
        );
      }
      if (!introZh) {
        return ApiResponse.error("精选插件需填写中文介绍 introZh", 400);
      }
      const input: CuratedPluginInput = {
        pluginId,
        name,
        description,
        introZh,
        repoUrl,
        stars: Number.isFinite(Number(body?.stars)) ? Number(body.stars) : undefined,
        category: body?.category ? String(body.category) : undefined,
        tags: Array.isArray(body?.tags) ? body.tags.map(String) : undefined,
        capabilities: Array.isArray(body?.capabilities)
          ? body.capabilities.map(String)
          : undefined,
        icon: body?.icon ? String(body.icon) : undefined,
      };
      const curated = await upsertCurated(input);
      return ApiResponse.ok({ curated });
    } catch (error) {
      return ApiResponse.error(
        error instanceof Error ? error.message : "保存精选插件失败",
        500
      );
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true }
);