import { AppException } from "../shared/exceptions"
import { findStudioVideoModel } from "../shared/studio-models"

import { readReferenceImages } from "../generation-provider"
import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * 字节 Seedance 家族视频供应商（图生视频闭环：seedance-2-5 / seedance-2-5-edit /
 * seedance-2-0 / seedance-2-0-fast），走火山方舟 ModelArk 内容生成任务三跳链路：
 *
 * ① POST {BYTEPLUS_ARK_BASE_URL}/api/v3/contents/generations/tasks
 *   body { model, content: [{type:"text"},{type:"image_url"}…], duration, ratio,
 *   watermark:false } —— 参考图按序附加 image_url（data URL 直传；首张 = 主参考，
 *   Seedance Edit 以其为画面/首帧真相源做多参考编辑）
 * ② GET /api/v3/contents/generations/tasks/{id} 轮询 status
 *   （queued/running → succeeded/failed；窗口 480s < 编排层 600s 超时）
 * ③ GET content.video_url 下载 mp4 字节
 *
 * - 凭据：BYTEPLUS_ARK_API_KEY（与 connectors/byteplus-video-connector 同一变量）
 * - 端点覆盖：BYTEPLUS_ARK_BASE_URL（缺省 https://ark.cn-beijing.volces.com）
 * - 计价：lib/studio-models 视频目录官方指导价单源（seedance-2-5-edit 0.35）
 * - 参数：providerOptions.model 须 seedance 前缀（缺省 seedance-2-5-edit）；
 *   duration 兼容 durationSec（Command Bar 字段）钳制 3-12s；
 *   ratio 由 aspectRatio 透传（缺省 9:16 竖版）
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；
 *   创建/轮询/下载失败、status=failed、轮询超时 → PROVIDER_UPSTREAM_FAILED 502
 */

export const BYTEPLUS_SEEDANCE_PROVIDER_ID = "byteplus-seedance"

const SEEDANCE_FAMILY_DEFAULT_MODEL = "seedance-2-5-edit"
const SEEDANCE_FAMILY_DEFAULT_PRICE_USD = 0.35
const SEEDANCE_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com"
const SEEDANCE_DEFAULT_RATIO = "9:16"
const SEEDANCE_DEFAULT_DURATION = 5
const SEEDANCE_MIN_DURATION = 3
const SEEDANCE_MAX_DURATION = 12
const SEEDANCE_REQUEST_TIMEOUT_MS = 30_000
const SEEDANCE_DOWNLOAD_TIMEOUT_MS = 120_000
export const SEEDANCE_POLL_INTERVAL_MS = 5_000
export const SEEDANCE_POLL_TIMEOUT_MS = 480_000
const RESPONSE_EXCERPT_MAX = 500

interface SeedanceTaskPayload {
  id?: unknown
  task_id?: unknown
  status?: unknown
  content?: { video_url?: unknown } | null
  usage?: unknown
  error?: { message?: unknown; code?: unknown } | null
  data?: { task_id?: unknown } | null
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function readPositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null
}

function requireCredentials(): string {
  const apiKey = process.env.BYTEPLUS_ARK_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "字节 Seedance 凭据缺失：请配置 BYTEPLUS_ARK_API_KEY（与 byteplus-video-connector 共用同一变量）",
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

/** fake timers 兼容轮询间隔（vi.advanceTimersByTimeAsync 可驱动） */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export const byteplusSeedanceProvider: GenerationProvider = {
  name: BYTEPLUS_SEEDANCE_PROVIDER_ID,
  providerVersion: "1",
  supportedJobTypes: ["video"],
  defaultModels: { video: SEEDANCE_FAMILY_DEFAULT_MODEL },

  estimateCost(input: GenerationProviderInput): number {
    const options = input.inputSnapshot.providerOptions
    const model =
      options && typeof options === "object"
        ? readString((options as Record<string, unknown>).model)
        : null
    if (model && model.startsWith("seedance")) {
      return findStudioVideoModel(model)?.officialPriceUsd ?? SEEDANCE_FAMILY_DEFAULT_PRICE_USD
    }
    return SEEDANCE_FAMILY_DEFAULT_PRICE_USD
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!byteplusSeedanceProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${BYTEPLUS_SEEDANCE_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const baseUrl = (process.env.BYTEPLUS_ARK_BASE_URL?.trim() || SEEDANCE_DEFAULT_BASE_URL).replace(/\/+$/, "")
    const options =
      input.inputSnapshot.providerOptions && typeof input.inputSnapshot.providerOptions === "object"
        ? (input.inputSnapshot.providerOptions as Record<string, unknown>)
        : {}
    const modelOption = readString(options.model)
    const model = modelOption && modelOption.startsWith("seedance") ? modelOption : SEEDANCE_FAMILY_DEFAULT_MODEL
    const ratio = readString(options.ratio) ?? readString(options.aspectRatio) ?? SEEDANCE_DEFAULT_RATIO
    const durationRaw =
      readPositiveNumber(options.duration) ?? readPositiveNumber(options.durationSec) ?? SEEDANCE_DEFAULT_DURATION
    const duration = Math.min(SEEDANCE_MAX_DURATION, Math.max(SEEDANCE_MIN_DURATION, Math.round(durationRaw)))
    const references = readReferenceImages(input)

    // ① 创建任务：content 数组 = 文本指令 + 参考图 image_url（按序，首张主参考）
    const createResponse = await fetch(`${baseUrl}/api/v3/contents/generations/tasks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        content: [
          { type: "text", text: input.prompt },
          ...references.map((reference) => ({
            type: "image_url",
            image_url: { url: reference.dataUrl },
          })),
        ],
        duration,
        ratio,
        watermark: false,
      }),
      signal: AbortSignal.timeout(SEEDANCE_REQUEST_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `字节 Seedance 创建任务失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!createResponse.ok) {
      throw upstreamFailure(
        `字节 Seedance 创建任务失败：HTTP ${createResponse.status}，响应：${await responseExcerpt(createResponse)}`,
      )
    }
    const createPayload = (await createResponse.json().catch(() => null)) as SeedanceTaskPayload | null
    const taskId = readString(createPayload?.id) ?? readString(createPayload?.task_id) ?? readString(createPayload?.data?.task_id)
    if (!taskId) {
      throw upstreamFailure(
        `字节 Seedance 创建响应缺少任务 id：${JSON.stringify(createPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }

    // ② 轮询：queued/running → succeeded/failed（窗口 < 编排层 600s job 超时）
    const pollUrl = `${baseUrl}/api/v3/contents/generations/tasks/${taskId}`
    const pollDeadline = Date.now() + SEEDANCE_POLL_TIMEOUT_MS
    let videoUrl: string | null = null
    for (;;) {
      const pollResponse = await fetch(pollUrl, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(SEEDANCE_REQUEST_TIMEOUT_MS),
      }).catch((error: unknown) => {
        throw upstreamFailure(
          `字节 Seedance 轮询任务失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
      if (!pollResponse.ok) {
        throw upstreamFailure(
          `字节 Seedance 轮询任务失败：HTTP ${pollResponse.status}，响应：${await responseExcerpt(pollResponse)}`,
        )
      }
      const pollPayload = (await pollResponse.json().catch(() => null)) as SeedanceTaskPayload | null
      const status = readString(pollPayload?.status) ?? ""
      if (status === "succeeded" || status === "success") {
        videoUrl = readString(pollPayload?.content?.video_url)
        if (!videoUrl) {
          throw upstreamFailure(
            `字节 Seedance 任务成功但缺少 content.video_url：${JSON.stringify(pollPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
          )
        }
        break
      }
      if (status === "failed" || status === "fail") {
        const reason = readString(pollPayload?.error?.message) ?? JSON.stringify(pollPayload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""
        throw upstreamFailure(`字节 Seedance 任务失败：status=failed，原因：${reason}`)
      }
      if (Date.now() >= pollDeadline) {
        throw upstreamFailure(
          `字节 Seedance 轮询超时（${Math.round(SEEDANCE_POLL_TIMEOUT_MS / 1000)}s 内未完成，末次 status=${status || "UNKNOWN"}）`,
        )
      }
      await sleep(SEEDANCE_POLL_INTERVAL_MS)
    }

    // ③ 下载 mp4 字节
    const downloadResponse = await fetch(videoUrl, {
      signal: AbortSignal.timeout(SEEDANCE_DOWNLOAD_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `字节 Seedance 视频下载失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!downloadResponse.ok) {
      throw upstreamFailure(`字节 Seedance 视频下载失败：HTTP ${downloadResponse.status}`)
    }
    const buffer = Buffer.from(await downloadResponse.arrayBuffer())
    return { buffer, contentType: "video/mp4", fileExtension: "mp4" }
  },
}
