import { withRBAC } from "@/lib/server/api-handler"
import { ingestHotReferences } from "@/lib/server/growth/hot-reference-service"
import { fetchYoutubeShortsTrending } from "@/lib/server/growth/video-archive-service"

/**
 * 抓 YouTube Shorts 热门榜单（TOP N）并摄入爆款库。
 * 用 yt-dlp 抓 hashtag #shorts（零成本、无需 API key），自动填充真实 Shorts 直链。
 *   body: { limit?: number } 默认 20，上限 50
 */
export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json().catch(() => ({}))
  const limit = Math.min(Math.max(Number(body.limit) || 20, 1), 50)

  const trending = await fetchYoutubeShortsTrending(limit)
  const items = trending.map((t) => {
    const videoId = (t.url.split("/shorts/")[1] ?? "").split(/[?#]/)[0]
    return {
      platform: "YOUTUBE_SHORTS",
      videoId,
      sourceUrl: t.url,
      title: t.title,
    }
  })

  const result = await ingestHotReferences(ctx.workspaceId, ctx.userId || "system", {
    items,
    source: "PROVIDER",
  })
  return Response.json({ success: true, data: { ...result, fetched: trending.length } })
}, "MEMBER")
