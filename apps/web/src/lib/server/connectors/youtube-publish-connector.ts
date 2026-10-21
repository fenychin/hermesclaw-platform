/** 发布模式（行业包契约在发行版/包内定义；底座连接器仅需宽类型） */
type DistributionMode = string

/**
 * YouTube Data API v3 连接器 —— social.publish.YOUTUBE_SHORTS
 *
 * 端点：POST https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status
 * 认证：OAuth 2.0 Bearer（YOUTUBE_OAUTH_ACCESS_TOKEN，禁止明文落库，走 Secret 管理）
 * 分发模式：DRAFT_ONLY → privacyStatus=unlisted（不公开）；SEMI_AUTO（审批后）→ private/public
 *
 * 域：apps/web 集成层（OpenClaw 执行域投影）。返回结构化结果（平台视频 ID/URL 或 failureReason）。
 */

export interface YouTubePublishResult {
  outcome: "success" | "failure"
  platformVideoId?: string
  url?: string
  failureReason?: string
}

export async function publishYouTubeVideo(
  input: {
    title: string
    description?: string
    videoUrl: string // 已上传的视频 URL（上传步骤走 YouTube upload）
    mode: DistributionMode
  },
): Promise<YouTubePublishResult> {
  const accessToken = process.env.YOUTUBE_OAUTH_ACCESS_TOKEN
  if (!accessToken) {
    return { outcome: "failure", failureReason: "缺少 YOUTUBE_OAUTH_ACCESS_TOKEN（走 Secret 管理注入）" }
  }

  // DRAFT_ONLY → unlisted；否则 private（公开需人工确认）
  const privacyStatus = input.mode === "DRAFT_ONLY" ? "unlisted" : "private"

  const body = {
    snippet: { title: input.title, description: input.description ?? "" },
    status: { privacyStatus, selfDeclaredMadeForKids: false },
  }

  try {
    const res = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    )
    const data = await res.json()
    if (!res.ok) {
      return {
        outcome: "failure",
        failureReason: `YouTube 发布失败：HTTP ${res.status} ${data?.error?.message ?? ""}`,
      }
    }
    const id = data.id as string
    return { outcome: "success", platformVideoId: id, url: `https://youtu.be/${id}` }
  } catch (err) {
    return { outcome: "failure", failureReason: err instanceof Error ? err.message : "YouTube 发布异常" }
  }
}
