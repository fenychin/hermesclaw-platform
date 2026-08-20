import { withRBAC } from "@/lib/server/api-handler"
import {
  archiveHotReference,
  archiveHotReferences,
  listPendingArchive,
} from "@/lib/server/growth/video-archive-service"

/**
 * 视频归档触发端点（转存 OSS 抓取管线）：
 *   POST { id }        —— 归档单个（同步，返回结果）
 *   POST { ids: [] }   —— 归档批量（同步顺序，返回结果数组）
 *   POST { all: true } —— 归档全部待归档记录（同步，最多 50 条）
 *
 * 注意：yt-dlp + ffmpeg 耗时较长，批量归档会阻塞请求直到全部完成。
 *       前端调用时建议单个触发，或批量后轮询 videoArchiveStatus 追踪进度。
 */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json().catch(() => ({}))

  // 单个归档
  if (typeof body.id === "string" && body.id) {
    const result = await archiveHotReference(ctx.workspaceId, body.id)
    return Response.json({ success: true, data: result })
  }

  // 批量归档（显式 ids）
  if (Array.isArray(body.ids) && body.ids.length > 0) {
    const ids = body.ids.slice(0, 200).map(String)
    const results = await archiveHotReferences(ctx.workspaceId, ids)
    return Response.json({ success: true, data: results })
  }

  // 归档全部待归档
  if (body.all === true) {
    const pending = await listPendingArchive(ctx.workspaceId, 50)
    const results = await archiveHotReferences(ctx.workspaceId, pending.map((p) => p.id))
    return Response.json({ success: true, data: results, total: results.length })
  }

  return Response.json(
    { success: false, error: "缺少归档目标：需提供 id / ids[] / all=true" },
    { status: 400 },
  )
}, "MEMBER")
