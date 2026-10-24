/**
 * GET /api/projects/archived — 已归档（软删除）项目治理视图
 *
 * P2.2 R-03 软删除治理视图：列出已软删除的项目，供管理后台审计追溯。
 *
 * 三域归属：Hermes Control Kernel（治理层 — 审计追溯）
 *
 * 安全约束：
 *   - RBAC 最低角色 ADMIN（仅管理员可查看已归档项目）
 *   - workspace 边界校验
 *   - 返回基础元数据（不含关联 WorkflowRun/Task，避免数据膨胀）
 *
 * 用法：
 *   GET /api/projects/archived?page=1&limit=20
 *
 * 返回结构：
 *   { projects: [{ id, name, type, status, owner, ..., deletedAt }], total, page, limit }
 */
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { logger } from "@/lib/logger";
import { listArchivedProjects } from "@/lib/server/project-service";
import type { WorkspaceContext } from "@/lib/workspace";

export const GET = withRBAC(
  async (req: Request, ctx: WorkspaceContext) => {
    try {
      const sp = new URL(req.url).searchParams;
      const page = Math.max(parseInt(sp.get("page") || "1", 10) || 1, 1);
      const limit = Math.min(Math.max(parseInt(sp.get("limit") || "20", 10) || 20, 1), 100);

      const result = await listArchivedProjects(ctx.workspaceId, page, limit, { userId: ctx.userId, role: ctx.role });

      logger.info("[GET /api/projects/archived] 已归档项目查询成功", {
        workspaceId: ctx.workspaceId,
        total: result.total,
        page,
        limit,
      });

      return ApiResponse.ok(result);
    } catch (error) {
      logger.error("[GET /api/projects/archived] 失败", {
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError("获取已归档项目失败", 500);
    }
  },
  "ADMIN",
);
