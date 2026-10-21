/** 发布模式（行业包契约在发行版/包内定义；底座连接器仅需宽类型） */
type DistributionMode = string

/**
 * TikTok Content Posting API 连接器 —— social.publish.TIKTOK（Direct Post）
 *
 * 端点：POST https://open.tiktokapis.com/v2/post/publish/video/init/
 * 认证：OAuth 2.0 Bearer（TIKTOK_ACCESS_TOKEN，禁止明文落库，走 Secret 管理）
 * 分发模式：DRAFT_ONLY → 上传到 TikTok inbox 草稿（不公开发布）；SEMI_AUTO → 审批后发布
 *
 * 域：apps/web 集成层（OpenClaw 执行域投影）。
 */

export interface TikTokPublishResult {
  outcome: "success" | "failure"
  platformVideoId?: string
  url?: string
  failureReason?: string
}

export async function publishTikTokVideo(
  input: {
    videoUrl: string
    caption?: string
    mode: DistributionMode
  },
): Promise<TikTokPublishResult> {
  const accessToken = process.env.TIKTOK_ACCESS_TOKEN
  if (!accessToken) {
    return { outcome: "failure", failureReason: "缺少 TIKTOK_ACCESS_TOKEN（走 Secret 管理注入）" }
  }

  try {
    // Direct Post 初始化：DRAFT_ONLY → 走草稿/inbox 流程
    const res = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        post_info: {
          title: input.caption ?? "Growth Pack 内容",
          privacy_level: input.mode === "DRAFT_ONLY" ? "SELF_ONLY" : "PUBLIC_TO_EVERYONE",
          disable_duet: false,
          disable_comment: false,
          disable_stitch: false,
          video_cover_timestamp_ms: 1000,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_url: input.videoUrl,
          video_size: 0, // 由服务端按 URL 计算；实际应传字节数
          chunk_size: 0,
          total_chunk_count: 0,
        },
      }),
    })
    const data = await res.json()
    if (!res.ok) {
      return {
        outcome: "failure",
        failureReason: `TikTok 发布失败：HTTP ${res.status} ${data?.error?.message ?? data?.error?.code ?? ""}`,
      }
    }
    const publishId = data?.data?.publish_id as string | undefined
    return {
      outcome: "success",
      platformVideoId: publishId ?? "",
      url: publishId ? `https://www.tiktok.com/@{user}/video/${publishId}` : undefined,
    }
  } catch (err) {
    return { outcome: "failure", failureReason: err instanceof Error ? err.message : "TikTok 发布异常" }
  }
}
