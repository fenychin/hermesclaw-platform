/**
 * /api/brain/agents/[id] — 智慧大脑 · 智能体详情管道（§8.2 三域 Store 隔离薄门卫）
 *
 * D1 修复（2026-07-20）：
 *   审查报告 §六 P1-B11 指出 /brain/agents/[id] 子页面直接 fetch /api/agents/[id]，
 *   绕过了 §8.2 三域 Store 隔离原则。本路由作为薄门卫，强制 RBAC + workspaceId 注入，
 *   复用 /api/agents/[id] 的服务层（serializeAgent / patchAgent / deleteAgent / getAgentEvidence）。
 *
 *   - GET   /api/brain/agents/[id]     → 智能体详情（含 evidence 派生字段）
 *   - PATCH /api/brain/agents/[id]     → 更新智能体
 *   - DELETE /api/brain/agents/[id]    → 删除智能体
 *
 * 设计原则：
 *   1. 不重复业务逻辑，复用 agent-mutations / agent-serializer / evidence-helpers
 *   2. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 *   3. 与 /api/agents/[id] 保持响应结构一致，便于前端无缝切换
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { AgentUpdateSchema, validateBody } from "@/lib/server/validators"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { serializeAgent } from "@/lib/server/agent-serializer"
import { patchAgent, deleteAgent, AgentMutationError } from "@/lib/server/agent-mutations"
import { ForbiddenError } from "@/lib/workspace"
import { getAgentEvidence } from "@/lib/server/evidence-helpers"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

function handleErr(e: unknown) {
  if (e instanceof AgentMutationError) return e.response ?? errorResponse(e.message, e.httpStatus)
  if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
  return errorResponse("服务器内部错误")
}

export const GET = withRBAC<RouteContext<{ id: string }>>(
  async (_request, ctx, routeContext) => {
    try {
      const { id } = await routeContext.params
      // A4 修复同步：不带 include，runLogs 走独立管道
      let agent = await prisma.agent.findUnique({
        where: { id, workspaceId: ctx.workspaceId },
      })
      // 复合 ID 容错：内建/行业包智能体属平台资产，迁移后统一挂系统工作区
      // ws-system，而用户被路由到独立 ws-user-* 沙箱时，URL 形如
      // `${workspaceId}:agent-00X`（或裸 `agent-00X`），按 { id, workspaceId }
      // 精确匹配会 404（智能体不存在）。剥离工作区前缀后回退到系统工作区
      // （legacy 复合 ID `default:${bareId}` 行数据随迁移搬到 ws-system，ID 本身不改名）。
      if (!agent) {
        const bareId = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id
        agent =
          (await prisma.agent.findUnique({
            where: { id: `default:${bareId}`, workspaceId: SYSTEM_WORKSPACE_ID },
          })) ??
          (await prisma.agent.findUnique({
            where: { id: bareId, workspaceId: SYSTEM_WORKSPACE_ID },
          }))
      }
      if (!agent) return errorResponse("智能体不存在", 404)
      const evidence = await getAgentEvidence(ctx.workspaceId, agent.id)
      return successResponse({ agent: { ...serializeAgent(agent as any), ...evidence } })
    } catch {
      return errorResponse("服务器内部错误")
    }
  },
  "VIEWER",
)

export const PATCH = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeContext) => {
    try {
      const { id } = await routeContext.params
      const parsed = validateBody(await request.json(), AgentUpdateSchema)
      if (parsed instanceof Response) return parsed
      return successResponse({
        agent: serializeAgent(await patchAgent(id, ctx.workspaceId, parsed) as any),
      })
    } catch (e) {
      return handleErr(e)
    }
  },
  "MEMBER",
)

export const DELETE = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeContext) => {
    try {
      const { id } = await routeContext.params
      return successResponse(await deleteAgent(id, ctx.workspaceId, request))
    } catch (e) {
      return handleErr(e)
    }
  },
  "ADMIN",
)
