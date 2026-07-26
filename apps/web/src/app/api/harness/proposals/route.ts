import { ApiResponse } from '@/lib/server/api-response'; import { prisma } from '@/lib/prisma'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import type { WorkspaceContext } from '@/lib/workspace'
import { serializeProposal } from '@/lib/server/harness-proposal-service'

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext, _routeCtx: RouteContext) => {
  try {
    const status = new URL(req.url).searchParams.get('status')
    const where = status ? ({ workspaceId: ctx.workspaceId, status } as any) : { workspaceId: ctx.workspaceId }
    const proposals = await prisma.harnessProposal.findMany({ where, orderBy: { createdAt: 'desc' } })
    return ApiResponse.ok({ proposals: proposals.map(serializeProposal) })
  } catch (error) { return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500) }
}, 'VIEWER')
