import { ApiResponse } from '@/lib/server/api-response'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma-v3/client'

export const GET = withRBAC<RouteContext<{ sessionId: string }>>(
  async (req, ctx, routeCtx) => {
    const { sessionId } = await routeCtx.params

    const { searchParams } = new URL(req.url)
    const status = searchParams.get('status')

    const whereClause: Prisma.SubAgentTaskWhereInput = {
      sessionId,
      workspaceId: ctx.workspaceId,
      ...(status ? { status } : {})
    }

    const tasks = await prisma.subAgentTask.findMany({
      where: whereClause,
      orderBy: {
        createdAt: 'asc'
      }
    })

    return ApiResponse.ok(tasks)
  },
  'MEMBER'
)
