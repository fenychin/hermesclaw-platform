import { withRBAC } from "@/lib/server/api-handler"
import { selectImage } from "@/lib/server/growth/image-gen-service"

/** 图像生成：人工选图入素材库（选图即人审，无审批门） */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await selectImage(ctx.workspaceId, ctx.userId || "system", {
    imageId: body.imageId ?? "",
  })
  return Response.json({ success: true, data: result })
}, "MEMBER")
