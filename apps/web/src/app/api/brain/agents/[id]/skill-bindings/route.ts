/**
 * /api/brain/agents/[id]/skill-bindings — 智慧大脑 · 技能绑定管道（§8.2 三域 Store 隔离薄门卫）
 *
 * D2 修复（2026-07-20）：
 *   /brain/agents/[id] 子页面的技能绑定操作必须通过 /api/brain/* 管道。
 *   本路由作为薄门卫，强制 RBAC + workspaceId 注入，复用 SkillBindingService + createSkillBindingProposal 服务。
 *
 *   - GET    /api/brain/agents/[id]/skill-bindings          → 查询已绑定 Skill 列表
 *   - PUT    /api/brain/agents/[id]/skill-bindings          → 批量绑定变更（创建提案）
 *   - PATCH  /api/brain/agents/[id]/skill-bindings          → 兼容 PUT
 *   - POST   /api/brain/agents/[id]/skill-bindings          → 绑定单个 Skill
 *   - DELETE /api/brain/agents/[id]/skill-bindings?bindingId=xxx → 解绑 Skill
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { actorFromSession } from "@/lib/server/audit"
import { SkillBindingService } from "@/lib/server/skill-binding-service"
import {
  createSkillBindingProposal,
  type SkillBindingPatch,
} from "@/lib/server/skill-binding-proposal-service"

type RouteCtx = RouteContext<{ id: string }>

export const GET = withRBAC(
  async (_request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    try {
      const { id: agentId } = await routeContext.params
      const bindings = await SkillBindingService.listBindingsByAgent(agentId, ctx.workspaceId)
      return ApiResponse.ok(bindings)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "查询 Skill 绑定列表失败",
        500,
      )
    }
  },
  "VIEWER",
)

export const PUT = withRBAC(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    const { id: agentId } = await routeContext.params
    const actor = await actorFromSession()

    let body: Record<string, unknown> = {}
    try {
      body = await request.json()
    } catch {
      return ApiResponse.error("请求体解析失败", 400)
    }

    const patches = body.skillBindings
    if (!Array.isArray(patches)) {
      return ApiResponse.error("参数 'skillBindings' 必须是数组", 400)
    }

    const result = await createSkillBindingProposal(
      ctx.workspaceId,
      agentId,
      actor,
      patches as SkillBindingPatch[],
    )
    if (!result.ok) return result.response
    return ApiResponse.ok(result.data)
  },
  "MEMBER",
)

// 兼容 PATCH 请求
export const PATCH = PUT

export const POST = withRBAC(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    try {
      const { id: agentId } = await routeContext.params
      const actor = await actorFromSession()

      let body: { skillId?: string; workflowRunId?: string } = {}
      try {
        body = await request.json()
      } catch {
        return ApiResponse.apiError("请求体解析失败", 400)
      }

      if (!body.skillId || typeof body.skillId !== "string") {
        return ApiResponse.apiError("参数 'skillId' 必须为非空字符串", 400)
      }

      const result = await SkillBindingService.createBinding({
        agentId,
        skillId: body.skillId,
        workspaceId: ctx.workspaceId,
        actor,
        workflowRunId: body.workflowRunId,
      })

      return ApiResponse.ok(result)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "Skill 绑定失败",
        500,
      )
    }
  },
  "MEMBER",
)

export const DELETE = withRBAC(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    try {
      const { id: agentId } = await routeContext.params
      const actor = await actorFromSession()
      const url = new URL(request.url)
      const bindingId = url.searchParams.get("bindingId")

      if (!bindingId) {
        return ApiResponse.apiError("参数 'bindingId' 必填", 400)
      }

      const result = await SkillBindingService.deleteBinding(bindingId, ctx.workspaceId, actor)
      return ApiResponse.ok(result)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "Skill 解绑失败",
        500,
      )
    }
  },
  "MEMBER",
)
