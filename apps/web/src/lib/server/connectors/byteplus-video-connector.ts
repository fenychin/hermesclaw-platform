/** 发布模式（行业包契约在发行版/包内定义；底座连接器仅需宽类型） */
type DistributionMode = string

/**
 * BytePlus / 火山引擎 Seedance 视频生成连接器 —— video.generate.shots
 *
 * 端点：POST {BYTEPLUS_ARK_BASE_URL}/api/v3/contents/generations/tasks（ModelArk 视频生成任务）
 * 认证：API Key（BYTEPLUS_ARK_API_KEY，Bearer；禁止明文落库，走 Secret 管理）
 * 全配置化：provider/model/tier/endpoint 由 RenderProfile 传入，禁止硬编码模型
 *
 * 域：apps/web 集成层（OpenClaw 执行域投影）。返回任务 ID + 轮询状态。
 */

export interface BytePlusGenerateResult {
  outcome: "success" | "failure"
  taskId?: string
  assetId?: string
  cost?: number
  failureReason?: string
}

export async function generateBytePlusVideo(
  input: {
    prompt: string
    productImageUrl?: string // 图生视频（i2v）
    model: string
    endpoint?: string
    _mode?: DistributionMode // 占位，保持签名统一
  },
): Promise<BytePlusGenerateResult> {
  const apiKey = process.env.BYTEPLUS_ARK_API_KEY
  const baseUrl = process.env.BYTEPLUS_ARK_BASE_URL || "https://ark.cn-beijing.volces.com"
  if (!apiKey) {
    return { outcome: "failure", failureReason: "缺少 BYTEPLUS_ARK_API_KEY（走 Secret 管理注入）" }
  }

  try {
    const res = await fetch(`${baseUrl}/api/v3/contents/generations/tasks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: input.model,
        content: [
          {
            type: "text",
            text: input.prompt,
          },
          ...(input.productImageUrl
            ? [{ type: "image_url", image_url: { url: input.productImageUrl } }]
            : []),
        ],
      }),
    })
    const data = await res.json()
    if (!res.ok) {
      return {
        outcome: "failure",
        failureReason: `BytePlus 视频生成失败：HTTP ${res.status} ${data?.error?.message ?? ""}`,
      }
    }
    const taskId = data?.id ?? data?.task_id ?? (data?.data?.task_id as string | undefined)
    return { outcome: "success", taskId, cost: undefined }
  } catch (err) {
    return { outcome: "failure", failureReason: err instanceof Error ? err.message : "BytePlus 生成异常" }
  }
}
