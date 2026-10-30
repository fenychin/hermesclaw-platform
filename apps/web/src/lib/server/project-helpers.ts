/**
 * 项目空间共享查询辅助函数
 *
 * —— 消除 projects/[id]/route.ts、projects/[id]/tasks/route.ts、
 *    projects/[id]/memory/route.ts 中重复出现的
 *    "prisma.project.findFirst({ where: { id, workspaceId } }) + 404 检查" 样板。
 *
 * —— AGENTS.md §4.11 数据隔离：强制 workspaceId 过滤。
 * —— 2026-10-15 项目多用户协作：叠加项目成员门禁（project-access.ts），
 *    workspace MEMBER/VIEWER 仅可访问自己被拉入的项目（管理员豁免）。
 */
import { errorResponse } from "@/lib/api-utils"
import { assertProjectAccess, type ProjectRole } from "@/lib/server/project-access"
import type { WorkspaceContext } from "@/lib/workspace"
import type { Project } from "@/generated/prisma-v3/client"

/**
 * 按 id + workspaceId 查找项目并执行项目成员门禁；不存在或无权访问时返回 404 Response。
 *
 * P0-1 修复：强制过滤 `deletedAt: null`，软删除项目对所有使用此 helper 的路由
 * 返回 404（与 R-03 软删除治理边界对齐）。
 *
 * 2026-10-15：minRole 控制项目级角色要求（默认 "VIEWER" 只读可见）：
 *   - 读路由保持默认；子资源写路由传 "MEMBER"；审批/成员管理传 "OWNER"。
 *   - workspace ADMIN/OWNER 豁免成员校验（租户治理者）。
 *
 * 影响范围：8 个路由（connections/context/files/memory/skill-bindings/tasks/approve/reject）
 *
 * @returns 项目记录（保证非 null 且 deletedAt 为 null），或 404/403 Response（调用方须直接 return）
 */
export async function findProjectOrThrow(
  projectId: string,
  ctx: WorkspaceContext,
  minRole: ProjectRole = "VIEWER",
): Promise<Project | Response> {
  return assertProjectAccess(ctx, projectId, minRole)
}
