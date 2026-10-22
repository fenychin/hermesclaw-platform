import { AppException } from "@/lib/server/exceptions"

import { readReferenceImages } from "../generation-provider"
import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * 智谱 CogVideoX-3 视频供应商（P9-2：video 真实化）
 *
 * 官方三跳链路：POST {ZHIPU_BASE_URL}/videos/generations 创建任务（request_id 复用
 * idempotencyKey 幂等溯源）→ GET /async-result/{id} 轮询 task_status（创建成功后立即
 * 首轮轮询，PROCESSING 期间按 POLL_INTERVAL_MS 推进，窗口上限 POLL_TIMEOUT_MS 须小于
 * 编排层 600s job 超时）→ SUCCESS 后 GET video_result[0].url 下载 mp4 字节。
 * - 凭据：ZHIPU_API_KEY（与 llm-provider / cogview 复用同一变量，.env 单源）
 * - 端点覆盖：ZHIPU_BASE_URL（与 llm-provider / cogview 同一约定）
 * - 计价：官方公开价 1 元/次（cogvideox-3 speed 档）；estimateCost 为常数
 * - 参数：prompt 官方上限 512 字符钳制；providerOptions.size/fps/duration/quality/
 *   with_audio 透传覆盖（缺省 1080x1920 / 30 / 5 / speed / false）；
 *   duration 兼容读取 studio 链路的 durationSec（Command Bar 时长选择器字段名）；
 *   size 缺省时按 providerOptions.aspectRatio 映射官方支持分辨率（复刻比例选择生效）
 * - 图生视频（I2V）：referenceImages 非空时取首张 data URL 传官方 image_url 参数
 *   （复刻模板主参考 = 模板封面，作首帧构图引导）；无参考图保持纯文生视频不变
 * - 模型：providerOptions.model 以 cogvideox 前缀开头时透传（目录内显式选择），
 *   其余回落 cogvideox-3
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；不支持
 *   jobType PROVIDER_UNSUPPORTED_JOB_TYPE 400；创建/轮询/下载失败与 task_status=FAIL、
 *   轮询超时 PROVIDER_UPSTREAM_FAILED 502（消息含状态码与响应摘要）
 */

export const ZHIPU_COGVIDEOX_PROVIDER_ID = "zhipu-cogvideox"

export const COGVIDEOX_DEFAULT_MODEL = "cogvideox-3"
const COGVIDEOX_PROMPT_MAX_CHARS = 512
const COGVIDEOX_DEFAULT_SIZE = "1080x1920"
const COGVIDEOX_DEFAULT_FPS = 30
const COGVIDEOX_DEFAULT_DURATION = 5
const COGVIDEOX_PRICE_PER_VIDEO = 1
const COGVIDEOX_REQUEST_TIMEOUT_MS = 30_000
const COGVIDEOX_DOWNLOAD_TIMEOUT_MS = 120_000
export const COGVIDEOX_POLL_INTERVAL_MS = 5_000
export const COGVIDEOX_POLL_TIMEOUT_MS = 480_000
const COGVIDEOX_DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
const RESPONSE_EXCERPT_MAX = 500

/** aspectRatio → 官方支持分辨率（CogVideoX-3 支持档：720x480/1024x1024/1280x960/960x1280/1920x1080/1080x1920） */
const COGVIDEOX_ASPECT_SIZE: Record<string, string> = {
  "9:16": "1080x1920",
  "16:9": "1920x1080",
  "1:1": "1024x1024",
  "3:4": "960x1280",
  "4:3": "1280x960",
}

interface CogVideoXProviderOptions {
  size?: unknown
  fps?: unknown
  duration?: unknown
  /** studio 链路时长字段（Command Bar 时长选择器；与 duration 同义，后者优先） */
  durationSec?: unknown
  quality?: unknown
  with_audio?: unknown
  model?: unknown
  /** studio 链路比例选择（"9:16" 等）；size 缺省时映射官方支持分辨率 */
  aspectRatio?: unknown
}

interface CogVideoXTaskPayload {
  id?: unknown
  task_status?: unknown
  video_result?: { url?: unknown }[] | null
}

function requireCredentials(): string {
  const apiKey = process.env.ZHIPU_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "智谱 CogVideoX 凭据缺失：请配置 ZHIPU_API_KEY（与 llm-provider 共用同一变量）",
      503,
    )
  }
  return apiKey
}

function upstreamFailure(message: string): AppException {
  return new AppException("PROVIDER_UPSTREAM_FAILED", message, 502)
}

async function responseExcerpt(response: Response): Promise<string> {
  const text = await response.text().catch(() => "")
  return text.slice(0, RESPONSE_EXCERPT_MAX)
}

function readSnapshotString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function readPositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null
}

function readProviderOptions(snapshot: Record<string, unknown>): CogVideoXProviderOptions {
  const options = snapshot.providerOptions
  return options && typeof options === "object" ? (options as CogVideoXProviderOptions) : {}
}

/** fake timers 兼容的轮询间隔（vi.advanceTimersByTimeAsync 可驱动） */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export const zhipuCogVideoXProvider: GenerationProvider = {
  name: ZHIPU_COGVIDEOX_PROVIDER_ID,
  providerVersion: "2",
  supportedJobTypes: ["video"],
  defaultModels: { video: COGVIDEOX_DEFAULT_MODEL },

  estimateCost(_input: GenerationProviderInput): number {
    return COGVIDEOX_PRICE_PER_VIDEO
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!zhipuCogVideoXProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${ZHIPU_COGVIDEOX_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const baseUrl = process.env.ZHIPU_BASE_URL?.trim() || COGVIDEOX_DEFAULT_BASE_URL
    const options = readProviderOptions(input.inputSnapshot)
    const aspectRatio = readSnapshotString(options.aspectRatio)
    const size =
      readSnapshotString(options.size) ??
      (aspectRatio ? COGVIDEOX_ASPECT_SIZE[aspectRatio] : undefined) ??
      COGVIDEOX_DEFAULT_SIZE
    const fps = readPositiveNumber(options.fps) ?? COGVIDEOX_DEFAULT_FPS
    const duration =
      readPositiveNumber(options.duration) ??
      readPositiveNumber(options.durationSec) ??
      COGVIDEOX_DEFAULT_DURATION
    const quality = options.quality === "quality" ? "quality" : "speed"
    const withAudio = options.with_audio === true
    const modelOption = readSnapshotString(options.model)
    const model =
      modelOption && modelOption.startsWith("cogvideox") ? modelOption : COGVIDEOX_DEFAULT_MODEL
    const primaryReference = readReferenceImages(input)[0] ?? null

    const createResponse = await fetch(`${baseUrl}/videos/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: input.prompt.slice(0, COGVIDEOX_PROMPT_MAX_CHARS),
        quality,
        with_audio: withAudio,
        size,
        fps,
        duration,
        request_id: input.idempotencyKey,
        // 图生视频（官方 image_url 参数）：参考图作首帧/主体引导
        ...(primaryReference ? { image_url: primaryReference.dataUrl } : {}),
      }),
      signal: AbortSignal.timeout(COGVIDEOX_REQUEST_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `智谱 CogVideoX 创建任务失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!createResponse.ok) {
      throw upstreamFailure(
        `智谱 CogVideoX 创建任务失败：HTTP ${createResponse.status}，响应：${await responseExcerpt(createResponse)}`,
      )
    }
    const createPayload = (await createResponse.json().catch(() => null)) as CogVideoXTaskPayload | null
    const taskId = readSnapshotString(createPayload?.id)
    if (!taskId) {
      throw upstreamFailure(
        `智谱 CogVideoX 创建响应缺少任务 id：${JSON.stringify(createPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }

    const pollUrl = `${baseUrl}/async-result/${taskId}`
    const pollDeadline = Date.now() + COGVIDEOX_POLL_TIMEOUT_MS
    let videoUrl: string | null = null
    for (;;) {
      const pollResponse = await fetch(pollUrl, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(COGVIDEOX_REQUEST_TIMEOUT_MS),
      }).catch((error: unknown) => {
        throw upstreamFailure(
          `智谱 CogVideoX 轮询任务失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      if (!pollResponse.ok) {
        throw upstreamFailure(
          `智谱 CogVideoX 轮询任务失败：HTTP ${pollResponse.status}，响应：${await responseExcerpt(pollResponse)}`,
        )
      }
      const pollPayload = (await pollResponse.json().catch(() => null)) as CogVideoXTaskPayload | null
      const taskStatus = readSnapshotString(pollPayload?.task_status) ?? ""
      if (taskStatus === "SUCCESS") {
        videoUrl = readSnapshotString(pollPayload?.video_result?.[0]?.url)
        if (!videoUrl) {
          throw upstreamFailure(
            `智谱 CogVideoX 任务成功但缺少 video_result[0].url：${JSON.stringify(pollPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
          )
        }
        break
      }
      if (taskStatus === "FAIL") {
        throw upstreamFailure(
          `智谱 CogVideoX 任务失败：task_status=FAIL，响应：${JSON.stringify(pollPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
        )
      }
      if (Date.now() >= pollDeadline) {
        throw upstreamFailure(
          `智谱 CogVideoX 轮询超时（${Math.round(COGVIDEOX_POLL_TIMEOUT_MS / 1000)}s 内未完成，末次 task_status=${taskStatus || "UNKNOWN"}）`,
        )
      }
      await sleep(COGVIDEOX_POLL_INTERVAL_MS)
    }

    const downloadResponse = await fetch(videoUrl, {
      signal: AbortSignal.timeout(COGVIDEOX_DOWNLOAD_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `智谱 CogVideoX 视频下载失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!downloadResponse.ok) {
      throw upstreamFailure(`智谱 CogVideoX 视频下载失败：HTTP ${downloadResponse.status}`)
    }
    const buffer = Buffer.from(await downloadResponse.arrayBuffer())
    return { buffer, contentType: "video/mp4", fileExtension: "mp4" }
  },
}
