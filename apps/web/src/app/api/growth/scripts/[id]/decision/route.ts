import { z } from "zod"
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import { decideScriptViaApproval } from "@/lib/server/content-factory/script-factory-service"

const scriptDecisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().max(500).optional(),
})

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const body = await req.json()
  const parsed = scriptDecisionSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_DECISION_INPUT_INVALID",
      "Script 裁决参数校验失败（decision 必须为 approved/rejected）",
      400,
      parsed.error.flatten(),
    )
  }
  const checkpoint = await decideScriptViaApproval(
    ctx.workspaceId,
    id,
    ctx.userId || "system",
    parsed.data.decision,
    parsed.data.reason,
  )
  return Response.json({ success: true, data: { checkpoint } })
}, "MEMBER")
