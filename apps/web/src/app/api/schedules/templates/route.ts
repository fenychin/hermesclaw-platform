/**
 * GET /api/schedules/templates — 获取当前工作空间真正可执行的自动化任务模板
 *
 * 三域归属：Hermes Control Kernel
 *
 * 仅返回真实可执行的 Industry Pack 工作流：
 *   - 已安装并 active 的 Industry Pack
 *   - meta / dag / steps 资产完整
 *   - DAG 中没有不支持的节点类型或 human-approval
 *   - requiredSkills 在 DB 中已 active
 *   - 对应 Workflow 已在当前 workspace 注册并 active
 *
 * 安全约束：
 *   - 最低角色 VIEWER
 *   - 只读，不写
 */
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { logger } from "@/lib/logger"
import { listRunnableScheduleTemplates } from "@/lib/server/scheduler/schedule-template-catalog"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export const GET = withRBAC(async (_req, ctx) => {
  try {
    const templates = await listRunnableScheduleTemplates(ctx.workspaceId)
    return ApiResponse.ok({ templates, total: templates.length })
  } catch (error) {
    logger.error("[GET /api/schedules/templates] 模板加载失败", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "加载模板失败",
      500,
    )
  }
}, "VIEWER")