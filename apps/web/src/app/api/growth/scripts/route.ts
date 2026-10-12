import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { AppException } from "@/lib/server/exceptions"
import {
  generateScriptInputSchema,
  generateScript,
  listScripts,
} from "@/lib/server/content-factory/script-factory-service"

const generateScriptBodySchema = generateScriptInputSchema.extend({
  briefId: z.string().min(1, "briefId 必填"),
})

export const POST = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const body = await req.json()
  const parsed = generateScriptBodySchema.safeParse(body)
  if (!parsed.success) {
    throw new AppException(
      "SCRIPT_GENERATE_INPUT_INVALID",
      "Script 生成参数校验失败",
      400,
      parsed.error.flatten(),
    )
  }
  const { briefId, ...input } = parsed.data
  const result = await generateScript(ctx.workspaceId, briefId, ctx.userId || "system", input)
  return Response.json({ success: true, data: { result } })
}, "MEMBER")

export const GET = withRBAC(async (
  req: Request,
  ctx: WorkspaceContext,
) => {
  const url = new URL(req.url)
  const scripts = await listScripts(ctx.workspaceId, {
    campaignId: url.searchParams.get("campaignId") ?? undefined,
    briefId: url.searchParams.get("briefId") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
  })
  return Response.json({ success: true, data: { scripts } })
}, "VIEWER")
