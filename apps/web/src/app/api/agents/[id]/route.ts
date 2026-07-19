/* eslint-disable @typescript-eslint/no-explicit-any */
import { prisma } from "@/lib/prisma"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { AgentUpdateSchema, validateBody } from "@/lib/server/validators"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import { serializeAgent } from "@/lib/server/agent-serializer"
import { patchAgent, deleteAgent, AgentMutationError } from "@/lib/server/agent-mutations"
import { ForbiddenError } from "@/lib/workspace"
import { getAgentEvidence } from "@/lib/server/evidence-helpers"

function handleErr(e: unknown) { 
  if (e instanceof AgentMutationError) return e.response ?? errorResponse(e.message, e.httpStatus); 
  if (e instanceof ForbiddenError) return errorResponse(e.message, 403); 
  return errorResponse("服务器内部错误") 
}

export const GET = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeContext) => {
    try {
      const { id } = await routeContext.params
      // A4 修复：改用 findUnique 不带 include，避免拉取所有 runLogs 造成内存压力。
      // runLogs 已通过 /api/agents/[id]/logs 独立管道提供，无需在此序列化。
      const agent = await prisma.agent.findUnique({
        where: { id, workspaceId: ctx.workspaceId },
      })
      if (!agent) return errorResponse("智能体不存在", 404)
      const evidence = await getAgentEvidence(ctx.workspaceId, id)
      return successResponse({ agent: { ...serializeAgent(agent as any), ...evidence } })
    } catch {
      return errorResponse("服务器内部错误")
    }
  },
  'VIEWER'
)

export const PATCH = withRBAC<RouteContext<{ id: string }>>(
  async (request, ctx, routeContext) => {
    try {
      const { id } = await routeContext.params
      const parsed = validateBody(await request.json(), AgentUpdateSchema)
      if (parsed instanceof Response) return parsed
      return successResponse({ 
        agent: serializeAgent(await patchAgent(id, ctx.workspaceId, parsed) as any) 
      })
    } catch (e) { 
      return handleErr(e) 
    }
  }, 
  'MEMBER'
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
  'ADMIN'
)
