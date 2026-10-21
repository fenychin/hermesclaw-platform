import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import { probeGatewayProviders } from "@/lib/server/llm-gateway"
import type { WorkspaceContext } from "@/lib/workspace"

/** POST /api/llm-gateway/health —— 探测所有已注册 Provider 并回写健康状态（ADMIN） */
export const POST = withRBAC(async (_request: Request, _ctx: WorkspaceContext) => {
  try {
    const results = await probeGatewayProviders()
    return ApiResponse.ok({ results })
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "健康探测失败", 500)
  }
}, "ADMIN")
