import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import { getIntegrationHealth } from "@/lib/server/integrations/integration-health-service"
import type { WorkspaceContext } from "@/lib/workspace"

/**
 * GET /api/integrations/health —— 智慧大脑第三方集成健康快照（B11-2）
 * 只读、无外部网络调用、无敏感信息；供运维/健康页与自动化巡检使用。
 */
export const GET = withRBAC(async (_request: Request, _ctx: WorkspaceContext) => {
  try {
    const snapshot = await getIntegrationHealth()
    return ApiResponse.ok(snapshot)
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "集成健康检查失败", 500)
  }
}, "VIEWER")
