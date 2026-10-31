/**
 * Project Mutation Service — 项目变更（PATCH/DELETE）
 */
import { prisma } from "@/lib/prisma"
import { stringifyJsonField } from "@/lib/api-utils"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export class ProjectMutationError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "ProjectMutationError" }
}

/** PATCH /api/projects/:id 的请求体（与 ProjectPatchSchema 对齐） */
export interface ProjectPatchBody {
  name?: string
  type?: string
  status?: string
  owner?: string
  relatedClient?: string | null
  country?: string | null
  industryId?: string | null
  description?: string | null
  productLine?: string | null
  activeAgents?: string[]
  riskPoints?: string[]
  nextActions?: string[]
  tags?: string[]
}

/** PATCH 允许更新的字段（与 ProjectPatchSchema 对齐） */
type ProjectUpdateData = {
  name?: string
  type?: string
  status?: string
  owner?: string
  relatedClient?: string | null
  country?: string | null
  industryId?: string | null
  description?: string | null
  productLine?: string | null
  activeAgents?: string
  riskPoints?: string
  nextActions?: string
  tags?: string
}

export async function patchProject(id: string, workspaceId: string, body: ProjectPatchBody) {
  // R-03: 排除软删除项目（findFirst + deletedAt: null）
  const existing = await prisma.project.findFirst({ where: { id, workspaceId, deletedAt: null } })
  if (!existing) throw new ProjectMutationError(404, "项目不存在")
  const data: ProjectUpdateData = {}
  // 逐字段赋值：nullable 标量字段（relatedClient/country/industryId/description/productLine）与 string 字段
  // 混在联合键循环里会使写目标类型塌缩为 string | undefined，故按字段显式展开
  if (body.name !== undefined) data.name = body.name
  if (body.type !== undefined) data.type = body.type
  if (body.status !== undefined) data.status = body.status
  if (body.owner !== undefined) data.owner = body.owner
  if (body.relatedClient !== undefined) data.relatedClient = body.relatedClient
  if (body.country !== undefined) data.country = body.country
  if (body.industryId !== undefined) data.industryId = body.industryId
  if (body.description !== undefined) data.description = body.description
  if (body.productLine !== undefined) data.productLine = body.productLine
  for (const k of ["tags", "activeAgents", "riskPoints", "nextActions"] as const) if (body[k] !== undefined) data[k] = stringifyJsonField(body[k])
  const project = await prisma.project.update({ where: { id }, data })
  void writeAuditLog({ actor: await actorFromSession(), action: AuditAction.PROJECT_UPDATE, targetType: "project", targetId: id, detail: `更新项目: ${project.name}`, riskLevel: "low", workspaceId }).catch((err) => {
    logger.error("[project-mutations] project.update 审计写入失败", { projectId: id, error: err instanceof Error ? err.message : String(err) })
  })
  return project
}

/**
 * R-03: 改为软删除（原为物理删除）
 * 依据 AGENTS.md §3.5「审计轨迹禁止物理删除，过期数据只允许归档（软标记）」
 * 保留项目记录与所有关联审计轨迹，仅标记 deletedAt
 */
export async function deleteProject(id: string, workspaceId: string) {
  const existing = await prisma.project.findFirst({ where: { id, workspaceId, deletedAt: null } })
  if (!existing) throw new ProjectMutationError(404, "项目不存在")
  await prisma.project.update({
    where: { id },
    data: { deletedAt: new Date(), status: "archived" },
  })
  // 保留原 project.delete 审计动作以兼容历史查询，新增 project.soft_deleted 标识软删除
  void writeAuditLog({ actor: await actorFromSession(), action: AuditAction.PROJECT_DELETE, targetType: "project", targetId: id, detail: `删除项目: ${existing.name}`, riskLevel: "high", workspaceId }).catch((err) => {
    logger.error("[project-mutations] project.delete 审计写入失败", { projectId: id, error: err instanceof Error ? err.message : String(err) })
  })
  void writeAuditLog({ actor: await actorFromSession(), action: AuditAction.PROJECT_SOFT_DELETED, targetType: "project", targetId: id, detail: `软删除项目: ${existing.name}（保留审计轨迹）`, riskLevel: "medium", workspaceId }).catch((err) => {
    logger.error("[project-mutations] project.soft_deleted 审计写入失败", { projectId: id, error: err instanceof Error ? err.message : String(err) })
  })
  return { deleted: true, softDeleted: true }
}
