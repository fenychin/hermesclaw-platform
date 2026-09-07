/**
 * GET /api/brain/memory/gaps —— 获取知识缺口列表
 * POST /api/brain/memory/gaps —— 创建知识缺口(AI 引擎调用)
 *
 * P1-5 统一 API: 从 /api/memory/gaps 收编到 /api/brain/memory 主管道。
 *
 * 治理对齐(AGENTS.md):
 * - §6.1 RBAC: GET=VIEWER, POST=MEMBER,强制 workspaceId 隔离
 * - §8.2 /brain 独立管道
 *
 * @module apps/web
 */
import { MemoryService } from "@/lib/server/memory-service"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { writeAuditLog } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(req.url)
    const workspaceId = ctx.workspaceId
    if (!workspaceId) {
      return ApiResponse.apiError("未加入任何工作空间，请联系管理员", 403)
    }
    const statusParam = searchParams.get("status")
    const status = statusParam === "open" || statusParam === "filling" || statusParam === "filled" || statusParam === "dismissed"
      ? statusParam
      : undefined
    const type = searchParams.get("type") || undefined

    const gaps = await MemoryService.listKnowledgeGaps(workspaceId, status, type)

    const formatted = gaps.map((g) => ({
      ...g,
      affectedWorkflows: g.affectedWorkflows
        ? (typeof g.affectedWorkflows === "string"
            ? JSON.parse(g.affectedWorkflows as string)
            : g.affectedWorkflows)
        : [],
      createdAt: g.createdAt.toISOString(),
      updatedAt: g.updatedAt.toISOString(),
    }))

    return ApiResponse.ok({ gaps: formatted })
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取知识缺口失败",
      500,
    )
  }
}, "VIEWER")

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const workspaceId = ctx.workspaceId
    if (!workspaceId) {
      return ApiResponse.apiError("未加入任何工作空间，请联系管理员", 403)
    }
    const body = await req.json()
    const actor = ctx.userId || "system"

    const gap = await MemoryService.createKnowledgeGap(workspaceId, {
      type: body.type || "missing_fact",
      title: body.title,
      description: body.description,
      impact: body.impact || "",
      affectedWorkflows: body.affectedWorkflows,
      suggestedSource: body.suggestedSource,
      priority: body.priority || "medium",
    })

    await writeAuditLog({
      actor,
      action: "knowledge_gap.created",
      targetType: "knowledge_gap",
      targetId: gap.id,
      detail: `[${gap.type}] ${gap.title}`,
      riskLevel: "low",
      workspaceId,
    }).catch(() => {})

    return ApiResponse.ok({ gap })
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "创建知识缺口失败",
      500,
    )
  }
}, "MEMBER")
