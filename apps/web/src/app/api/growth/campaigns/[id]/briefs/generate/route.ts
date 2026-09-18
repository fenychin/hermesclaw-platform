import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  generateBriefsInputSchema,
  generateBriefs,
} from "@/lib/server/content-factory/strategy-service"

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  let body: unknown = {}
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const parsed = generateBriefsInputSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "BRIEF_GENERATE_INPUT_INVALID",
      "Brief 生成参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const result = await generateBriefs(ctx.workspaceId, id, ctx.userId || "system", parsed.data)
  return Response.json({ success: true, data: { result } })
}, "MEMBER")
