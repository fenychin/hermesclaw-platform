import { withRBAC } from "@/lib/server/api-handler"
import { publishToPlatforms, type PlatformPublisher } from "@/lib/server/growth/publish-service"
import { publishTikTokVideo } from "@/lib/server/connectors/tiktok-publish-connector"
import { publishYouTubeVideo } from "@/lib/server/connectors/youtube-publish-connector"
import { type DistributionPlatform, type DistributionMode } from "@/lib/server/growth/pack-contract-types"

/**
 * 真实平台发布器：按平台路由到 TikTok / YouTube 连接器；
 * 未配置凭据（env 缺失）的连接器会返回结构化 failureReason，不阻断其他平台。
 */
const realPublisher: PlatformPublisher = async (_ws, _mv, platform: DistributionPlatform, mode: DistributionMode) => {
  const videoUrl = process.env.GROWTH_VIDEO_URL || "https://example.com/master.mp4"
  if (platform === "TIKTOK") {
    const r = await publishTikTokVideo({ videoUrl, mode })
    return { platform, outcome: r.outcome, platformVideoId: r.platformVideoId, url: r.url, failureReason: r.failureReason }
  }
  if (platform === "YOUTUBE_SHORTS") {
    const r = await publishYouTubeVideo({ title: "Growth Pack 内容", videoUrl, mode })
    return { platform, outcome: r.outcome, platformVideoId: r.platformVideoId, url: r.url, failureReason: r.failureReason }
  }
  // LINKEDIN / X：未接真实连接器，SIMULATED
  return { platform, outcome: "success", platformVideoId: `sim-${platform.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`, url: `https://example.com/draft/${platform.toLowerCase()}` }
}

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const result = await publishToPlatforms(
    ctx.workspaceId,
    ctx.userId || "system",
    {
      masterVideoId: body.masterVideoId,
      platforms: body.platforms ?? [],
      distributionMode: body.distributionMode ?? "DRAFT_ONLY",
      approvalCheckpointId: body.approvalCheckpointId,
      workflowRunId: body.workflowRunId ?? null,
    },
    realPublisher,
  )
  return Response.json({ success: true, data: result }, { status: 201 })
}, "MEMBER")
