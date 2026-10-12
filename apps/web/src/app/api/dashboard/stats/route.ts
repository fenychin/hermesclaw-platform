/**
 * 仪表盘行业 KPI API 路由
 *
 * 三域原则：行业 KPI 聚合逻辑属于行业包（industry-packs/<packId>），
 * 本路由仅作为通用 HTTP 入口通过动态 import 调用行业包 handler，
 * 避免 Hermes 控制平面对行业包代码产生编译期硬依赖。
 *
 * Phase 6 P6-1 能力缝正式化：handler 路径按 workspace 上下文的 industryId
 * （由 IndustryPackInstallation 推导）动态解析，路由内零行业常量。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import type { WorkspaceContext } from "@/lib/workspace"
import { withRBAC } from "@/lib/server/api-handler"
import { loadPackSrcModule } from "@/lib/server/pack-module-loader"

/** 行业包 dashboard-stats-handler 导出签名（能力缝 P6-1：getDashboardStats） */
type DashboardStatsHandler = (
  input: { workspaceId: string },
  deps: { prisma: typeof prisma },
) => Promise<unknown>

async function loadDashboardStatsHandler(industryId: string | undefined) {
  if (!industryId) return null
  try {
    // 动态加载行业包 handler。按磁盘绝对路径（相对 src/）运行时 import，
    // 对 bundler 透明、避免生产构建静态解析失败；不可用时返回 503 降级。
    const mod = (await loadPackSrcModule(industryId, "handlers/dashboard-stats-handler")) as {
      getDashboardStats?: DashboardStatsHandler
    }
    return {
      // 能力缝约定符号：行业包 handler 导出通用名 getDashboardStats（P6-1）
      getStats: mod.getDashboardStats as DashboardStatsHandler,
    }
  } catch (error) {
    logger.warn("[DashboardStatsRoute] 行业包 dashboard-stats-handler 不可用", {
      industryId,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  const handler = await loadDashboardStatsHandler(ctx.industryId)
  if (!handler) {
    return errorResponse("行业包未安装或不可用", 503)
  }

  try {
    return successResponse(await handler.getStats({ workspaceId: ctx.workspaceId }, { prisma }))
  } catch (error) {
    logger.error("GET /api/dashboard/stats: 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}, "VIEWER")
