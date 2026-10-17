/**
 * 项目访问统一门禁（2026-10-15 项目多用户协作）
 *
 * 隔离规则（AGENTS.md §6.1 租户边界延伸至项目级）：
 * - workspace ADMIN/OWNER 为租户治理者，豁免项目成员校验（可见全部项目）
 * - workspace MEMBER/VIEWER 只能访问自己被拉入的项目（ProjectMember.memberType=USER）
 * - 项目角色：OWNER=群主（成员增删/任务指派/讨论熔断）、MEMBER=协作、VIEWER=只读
 * - 非项目成员访问 → 统一 404（防 projectId 枚举探测）
 * - ctx.userId 缺失（dev DEV_BYPASS_AUTH 场景）→ 回退 workspace 级校验，不影响本地开发
 */
import { prisma } from "@/lib/prisma"
import { errorResponse } from "@/lib/api-utils"
import { isAdmin } from "@/lib/workspace-roles"
import type { WorkspaceContext } from "@/lib/workspace"
import type { Project } from "@/generated/prisma-v3/client"

export const PROJECT_ROLES = ["OWNER", "MEMBER", "VIEWER"] as const
export type ProjectRole = (typeof PROJECT_ROLES)[number]

const PROJECT_ROLE_PRIORITY: Record<ProjectRole, number> = { OWNER: 3, MEMBER: 2, VIEWER: 1 }

export type ProjectAccess =
  | {
      ok: true
      project: Project
      /** 当前用户的项目角色；null = workspace 管理员豁免或 dev 兜底（无项目角色，按满足任意 minRole 处理） */
      projectRole: ProjectRole | null
    }
  | { ok: false; status: number; message: string }

/** 解析项目 + 当前用户的项目角色（只解析不裁决，chat 等需要自定义拒绝行为的调用方使用） */
export async function resolveProjectAccess(
  ctx: WorkspaceContext,
  projectId: string,
): Promise<ProjectAccess> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, workspaceId: ctx.workspaceId, deletedAt: null },
  })
  if (!project) return { ok: false, status: 404, message: "项目不存在" }

  // 管理员豁免 / dev 兜底（无用户 id）：不要求项目成员资格
  if (!ctx.userId || isAdmin(ctx.role)) return { ok: true, project, projectRole: null }

  const member = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId: ctx.userId } },
    select: { role: true },
  })
  if (!member) return { ok: false, status: 404, message: "项目不存在" }
  return { ok: true, project, projectRole: member.role as ProjectRole }
}

function roleSufficient(projectRole: ProjectRole | null, minRole: ProjectRole): boolean {
  if (projectRole === null) return true // 管理员豁免 / dev 兜底
  return PROJECT_ROLE_PRIORITY[projectRole] >= PROJECT_ROLE_PRIORITY[minRole]
}

/**
 * 项目访问门禁：校验项目存在 + 当前用户项目级角色满足最低要求。
 * 通过返回 Project；不满足返回可直接 return 的 Response
 * （非成员 404 防枚举，成员但角色不足 403）。
 * 需要项目角色详情的调用方（成员管理/讨论引擎）改用 resolveProjectAccess。
 */
export async function assertProjectAccess(
  ctx: WorkspaceContext,
  projectId: string,
  minRole: ProjectRole = "VIEWER",
): Promise<Project | Response> {
  const access = await resolveProjectAccess(ctx, projectId)
  if (!access.ok) return errorResponse(access.message, access.status)
  if (!roleSufficient(access.projectRole, minRole)) {
    return errorResponse("项目权限不足", 403)
  }
  return access.project
}

/** 判定当前用户是否项目管理员（群主或 workspace 管理员豁免） */
export function isProjectAdmin(projectRole: ProjectRole | null): boolean {
  return projectRole === null || projectRole === "OWNER"
}
