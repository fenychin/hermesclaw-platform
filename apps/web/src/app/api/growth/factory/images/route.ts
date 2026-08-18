import { withRBAC } from "@/lib/server/api-handler"
import { listImages } from "@/lib/server/growth/image-gen-service"

/** 图像生成：候选列表（按 run 分组 / 已选过滤） */
export const GET = withRBAC(async (req: Request, ctx: any) => {
  const u = new URL(req.url)
  const workflowRunId = u.searchParams.get("workflowRunId") ?? undefined
  const selectedParam = u.searchParams.get("selected")
  const data = await listImages(ctx.workspaceId, {
    workflowRunId,
    selected: selectedParam == null ? undefined : selectedParam === "true",
  })
  return Response.json({ success: true, data: { images: data } })
}, "VIEWER")
