import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { successResponse, errorResponse } from "@/lib/api-utils"; import { type WorkspaceContext } from "@/lib/workspace"
import type { Prisma } from "@/generated/prisma-v3/client"
import { withRBAC } from "@/lib/server/api-handler"

function serializeAuditLog<T extends { createdAt: Date }>(log: T) { return { ...log, createdAt: log.createdAt.toISOString() } }

// PERF(v3.44.00-dev): 显式 select 字段，避免返回全字段导致 detail/contextSnapshot 大 JSON 传输
// —— 保留前端 audit-settings / workflow-health-monitor / industry-packs 等页面实际使用的字段
const AUDIT_LOG_SELECT = {
  id: true,
  workspaceId: true,
  actor: true,
  action: true,
  targetType: true,
  targetId: true,
  detail: true,
  riskLevel: true,
  automationLevel: true,
  status: true,
  triggeredBy: true,
  workflowRunId: true,
  contextSnapshot: true,
  createdAt: true,
} as const

// P1-7 修复：GET 补 withRBAC("VIEWER")，防止跨工作空间越权读取审计日志
// 2026-08-29 收敛：审计日志含项目构建过程等内部治理情报，仅全局管理员可读
// （与 models / channels 同款 "ADMIN" + requireGlobalAdmin 惯例）
export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(request.url)
    const page = Math.max(Number(searchParams.get("page")) || 1, 1)
    const limit = Math.min(Number(searchParams.get("limit")) || 100, 500)
    const where: Prisma.AuditLogWhereInput = { workspaceId: ctx.workspaceId }
    const actor = searchParams.get("actor"); if (actor) where.actor = actor
    const action = searchParams.get("action"); if (action) where.action = action
    const status = searchParams.get("status"); if (status) where.status = status
    const targetType = searchParams.get("targetType"); if (targetType) where.targetType = targetType
    const riskLevel = searchParams.get("riskLevel"); if (riskLevel) where.riskLevel = riskLevel
    // AGENTS.md §3.5 四层日志链顶层关联约定：支持按 workflowRunId 精确关联查询
    const workflowRunId = searchParams.get("workflowRunId"); if (workflowRunId) where.workflowRunId = workflowRunId
    const query = searchParams.get("query"); if (query) where.OR = [{ actor: { contains: query } }, { action: { contains: query } }, { targetType: { contains: query } }, { detail: { contains: query } }]
    const [logs, total] = await prisma.$transaction([
      prisma.auditLog.findMany({
        where,
        select: AUDIT_LOG_SELECT,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ])
    return successResponse({ logs: logs.map(serializeAuditLog), total, page, limit })
  } catch (error) { logger.error('GET /api/audit: 失败'); return errorResponse("服务器内部错误") }
}, "ADMIN", { requireGlobalAdmin: true })