/**
 * /api/tools/[id] —— 工具详情 / 更新 / 删除（§L.10 批次 B P1.4 真实缺口补齐）
 *
 * - GET    工具详情 + 最近 50 条 grant 记录 + 调用次数统计（VIEWER）
 * - PATCH  更新工具描述 / scopes / 风险等级 / 启用状态（MEMBER）
 * - DELETE 删除工具（ADMIN，仅无 grant 引用时可删）
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：所有操作强制 workspaceId 隔离
 * - §6.2 审计：PATCH/DELETE 写 AuditLog
 *
 * @module apps/web
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { parseJsonField, successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, guardRole } from "@/lib/workspace"
import type { ToolRegistry } from "@/generated/prisma-v3/client"
import { ToolUpdateSchema, validateBody } from "@/lib/server/validators"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

export const runtime = "nodejs"

function serializeTool(tool: ToolRegistry) {
  return {
    ...tool,
    scopes: parseJsonField(tool.scopes, []),
  }
}

type RouteCtx = { params: Promise<{ id: string }> }

// ------------------------------------------------------------
// GET /api/tools/[id]
// ------------------------------------------------------------
export async function GET(_request: Request, { params }: RouteCtx) {
  try {
    const ctx = await buildWorkspaceContext(_request)
    const { id } = await params

    const tool = await prisma.toolRegistry.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    })
    if (!tool) {
      return errorResponse("工具不存在或无权限访问", 404)
    }

    // 最近 grant 记录（最多 50 条）+ 调用次数
    const [grants, grantCount] = await Promise.all([
      prisma.toolGrant.findMany({
        where: { toolId: id, workspaceId: ctx.workspaceId },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.toolGrant.count({
        where: { toolId: id, workspaceId: ctx.workspaceId },
      }),
    ])

    return successResponse({
      tool: serializeTool(tool),
      stats: {
        grantCount,
        grants: grants.map((g) => ({
          id: g.id,
          agentId: g.agentId,
          scopes: parseJsonField(g.scopes, []),
          createdAt: g.createdAt.toISOString(),
        })),
      },
    })
  } catch (error) {
    logger.error("GET /api/tools/[id]: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}

// ------------------------------------------------------------
// PATCH /api/tools/[id]
// ------------------------------------------------------------
export async function PATCH(request: Request, { params }: RouteCtx) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const { id } = await params

    const rawBody = await request.json()
    const parsed = validateBody(rawBody, ToolUpdateSchema)
    if (parsed instanceof Response) return parsed
    const body = parsed

    const existing = await prisma.toolRegistry.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    })
    if (!existing) {
      return errorResponse("工具不存在或无权限访问", 404)
    }

    const updateData: Record<string, unknown> = {}
    if (body.description !== undefined) updateData.description = body.description
    if (body.category !== undefined) updateData.category = body.category
    if (body.scopes !== undefined) updateData.scopes = JSON.stringify(body.scopes)
    if (body.riskLevel !== undefined) updateData.riskLevel = body.riskLevel
    if (body.enabled !== undefined) updateData.enabled = body.enabled

    const updated = await prisma.toolRegistry.update({
      where: { id },
      data: updateData,
    })

    const actor = await actorFromSession()
    void writeAuditLog({
      actor,
      action: "tool.updated",
      targetType: "tool",
      targetId: id,
      detail: `更新工具 ${updated.name} 字段: ${Object.keys(updateData).join(",")}`,
      riskLevel: updated.riskLevel === "high" ? "high" : "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[api/tools/[id]] tool.updated 审计写入失败", {
        toolId: id,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ tool: serializeTool(updated) })
  } catch (error) {
    logger.error("PATCH /api/tools/[id]: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}

// ------------------------------------------------------------
// DELETE /api/tools/[id]
// ------------------------------------------------------------
export async function DELETE(request: Request, { params }: RouteCtx) {
  try {
    const ctx = await buildWorkspaceContext(request)
    // P1-1.4 修复：DELETE 与文件头注释声明一致，需 ADMIN 角色（原 requireWritable 仅排除 VIEWER）
    // requireWritable 仍保留以防御性校验可写权限，guardRole 进一步收紧到 ADMIN
    requireWritable(ctx.role)
    const guardResp = guardRole(ctx.role, "ADMIN", "删除工具需要 ADMIN 权限")
    if (guardResp) return guardResp
    const { id } = await params

    const existing = await prisma.toolRegistry.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
    })
    if (!existing) {
      return errorResponse("工具不存在或无权限访问", 404)
    }

    // 引用完整性：还有 grant 记录时拒绝删除
    const grantCount = await prisma.toolGrant.count({
      where: { toolId: id, workspaceId: ctx.workspaceId },
    })
    if (grantCount > 0) {
      return errorResponse(
        `该工具还有 ${grantCount} 条授权记录，请先清理授权再删除`,
        409,
      )
    }

    await prisma.toolRegistry.delete({ where: { id } })

    const actor = await actorFromSession()
    void writeAuditLog({
      actor,
      action: "tool.deleted",
      targetType: "tool",
      targetId: id,
      detail: `删除工具 ${existing.name}`,
      riskLevel: existing.riskLevel === "high" ? "high" : "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[api/tools/[id]] tool.deleted 审计写入失败", {
        toolId: id,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return successResponse({ id, deleted: true })
  } catch (error) {
    logger.error("DELETE /api/tools/[id]: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}
