import { ApiResponse } from '@/lib/server/api-response'; import { prisma } from '@/lib/prisma'
import { withRBAC, type RouteContext } from '@/lib/server/api-handler'
import type { WorkspaceContext } from '@/lib/workspace'
import type { Prisma } from '@/generated/prisma-v3/client'
import { serializeProposal } from '@/lib/server/harness-proposal-service'

// HarnessProposal.status 枚举值白名单（与 prisma/schema.prisma 对齐），避免字符串直传 Prisma 枚举字段
const HARNESS_PROPOSAL_STATUSES = ['draft', 'pending', 'approved', 'canary', 'active', 'deprecated', 'rejected', 'rolled_back'] as const

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext, _routeCtx: RouteContext) => {
  try {
    const rawStatus = new URL(req.url).searchParams.get('status')
    const status = HARNESS_PROPOSAL_STATUSES.find((s) => s === rawStatus)
    const where: Prisma.HarnessProposalWhereInput = status ? { workspaceId: ctx.workspaceId, status } : { workspaceId: ctx.workspaceId }
    const proposals = await prisma.harnessProposal.findMany({ where, orderBy: { createdAt: 'desc' } })
    return ApiResponse.ok({ proposals: proposals.map(serializeProposal) })
  } catch (error) { return ApiResponse.error(error instanceof Error ? error.message : '未知错误', 500) }
}, 'VIEWER')
