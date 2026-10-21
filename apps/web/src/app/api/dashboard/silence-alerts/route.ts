import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import type { WorkspaceContext } from "@/lib/workspace"
import { withRBAC } from "@/lib/server/api-handler"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

/**
 * ORRIX OS 底座：沉默预警依赖行业询盘数据，询盘模型已随 foreign-trade 包迁出。
 * 底座保留通用端点契约（返回空列表），行业实现由发行版/行业包 operation 提供。
 */
export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  try {
    void writeAuditLog({
      actor: await actorFromSession(),
      action: "dashboard.silence-alerts.read",
      targetType: "dashboard",
      targetId: `workspace:${ctx.workspaceId}`,
      detail: "沉默预警：底座无行业数据，行业实现由发行版提供",
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    })
    void prisma
    return successResponse({ alerts: [] })
  } catch (error) {
    logger.error("GET /api/dashboard/silence-alerts: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
