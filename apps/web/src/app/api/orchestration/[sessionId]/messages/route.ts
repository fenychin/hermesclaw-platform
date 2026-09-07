import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma-v3/client'

export const GET = withRBAC<RouteContext<{ sessionId: string }>>(
  async (req, ctx, routeCtx) => {
    const { sessionId } = await routeCtx.params

    const { searchParams } = new URL(req.url)
    const type = searchParams.get('type')

    const whereClause: Prisma.AgentMessageWhereInput = {
      sessionId,
      workspaceId: ctx.workspaceId,
      ...(type ? { messageType: type } : {})
    }

    const messages = await prisma.agentMessage.findMany({
      where: whereClause,
      orderBy: {
        createdAt: 'asc'
      }
    })

    return ApiResponse.ok(messages)
  },
  'MEMBER'
)
