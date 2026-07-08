import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"
import { validateBody } from "@/lib/server/validators"
import { AgentWizardCreateSchema } from "@/lib/server/validators"
import {
  createAgentFromWizard,
  AgentWizardServiceError,
} from "@/lib/server/agent-wizard-service"

function handleErr(e: unknown) {
  if (e instanceof AgentWizardServiceError) {
    return e.response ?? ApiResponse.apiError(e.message, e.httpStatus)
  }
  return ApiResponse.apiError("服务器内部错误", 500)
}

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const parsedBody = validateBody(await req.json(), AgentWizardCreateSchema)
  if (parsedBody instanceof Response) return parsedBody

  if (parsedBody.workspaceId !== ctx.workspaceId) {
    return ApiResponse.apiError("请求中的 workspaceId 与当前会话不一致", 403, "WORKSPACE_MISMATCH")
  }
  if (parsedBody.requestedBy !== ctx.userId) {
    return ApiResponse.apiError("请求中的 requestedBy 与当前登录用户不一致", 403, "REQUESTED_BY_MISMATCH")
  }

  try {
    const data = await createAgentFromWizard(parsedBody)
    return ApiResponse.ok(data)
  } catch (e) {
    return handleErr(e)
  }
}, "MEMBER")
