import { AppException } from "@/lib/server/exceptions"

import { NEGATIVE_PROMPT_BASE } from "./prompt-compiler"
import { BYTEPLUS_SEEDANCE_PROVIDER_ID, byteplusSeedanceProvider } from "./providers/byteplus-seedance-provider"
import { FFMPEG_COMPOSE_PROVIDER_ID, ffmpegComposeProvider } from "./providers/ffmpeg-compose-provider"
import { MINIMAX_T2A_PROVIDER_ID, minimaxT2aProvider } from "./providers/minimax-t2a-provider"
import { OPENAI_IMAGES_PROVIDER_ID, openaiImagesProvider } from "./providers/openai-images-provider"
import { ZHIPU_COGVIDEOX_PROVIDER_ID, zhipuCogVideoXProvider } from "./providers/zhipu-cogvideox-provider"
import { ZHIPU_COGVIEW_PROVIDER_ID, zhipuCogViewProvider } from "./providers/zhipu-cogview-provider"
import { ZHIPU_SMART_CAPTION_PROVIDER_ID, zhipuSmartCaptionProvider } from "./providers/zhipu-smart-caption-provider"

/**
 * 生成供应商契约（Prompt 5 / M3-B 执行正文第 3 条）：Provider Adapter 三接口
 * supportedJobTypes / estimateCost / generate。Provider 只产出确定性 buffer +
 * contentType，落盘与 Asset 落库统一由 Orchestrator 经 media-storage +
 * createAsset 完成（真实供应商接入时链路不变，P9 替换实现即可）。
 *
 * DeterministicMockProvider（注入 3：Mock 必须产出真实文件）：
 * - image / cover / video → 确定性 SVG（海报帧）
 * - subtitle → WebVTT 文件
 * - voice → 转写文本文件
 * - compose → JSON manifest
 * 同输入同输出（无时间戳/随机数），不调用任何网络或模型；
 * 失败注入走 inputSnapshot.providerOptions.mock.failOnce（首次调用抛错、
 * 重试成功，供重试链路与集成测试验证），delayMs 模拟执行耗时（R1 刷新恢复用）。
 */

export type GenerationJobType =
  | "image"
  | "video"
  | "voice"
  | "subtitle"
  | "cover"
  | "compose"

export const GENERATION_JOB_TYPES: readonly GenerationJobType[] = [
  "image",
  "video",
  "voice",
  "subtitle",
  "cover",
  "compose",
]

export function isGenerationJobType(value: string): value is GenerationJobType {
  return (GENERATION_JOB_TYPES as readonly string[]).includes(value)
}

export const DETERMINISTIC_MOCK_PROVIDER_ID = "deterministic-mock"
export const MOCK_GENERATION_MODEL = "mock-model-v1"

export interface MockProviderOptions {
  /** 首次 generate 抛错、重试成功（按 idempotencyKey 记忆，进程内存态） */
  failOnce?: boolean
  /** 模拟执行耗时毫秒（0-10000，默认 0；R1 刷新恢复 Playwright 用例依赖） */
  delayMs?: number
}

export interface GenerationProviderInput {
  jobId: string
  workspaceId: string
  jobType: GenerationJobType
  prompt: string
  negativePrompt: string
  /** GenerationJob.inputSnapshot 原样透传（不可变快照） */
  inputSnapshot: Record<string, unknown>
  idempotencyKey: string
  /**
   * 图生图/图生视频参考图（执行期由 orchestrator 从 inputSnapshot.components
   * 解析 assetId → data URL 后注入；空数组 = 纯文生图/文生视频）。
   * 首张为主参考（视频侧作 image_url 首帧引导）。
   */
  referenceImages?: GenerationReferenceImage[]
}

export interface GenerationReferenceImage {
  assetId: string
  kind: string
  /** base64 data URL（data:image/...;base64,...） */
  dataUrl: string
}

/** Provider 侧统一读取参考图（缺省空数组，向后兼容所有 Provider 实现） */
export function readReferenceImages(input: GenerationProviderInput): GenerationReferenceImage[] {
  return Array.isArray(input.referenceImages) ? input.referenceImages : []
}

export interface GenerationProviderOutput {
  buffer: Buffer
  contentType: string
  fileExtension: string
}

export interface GenerationProvider {
  readonly name: string
  readonly providerVersion: string
  readonly supportedJobTypes: readonly GenerationJobType[]
  /** 各 jobType 的默认模型 id（编排层落库 GenerationJob.model 的单源，P9-1） */
  readonly defaultModels: { readonly [K in GenerationJobType]?: string }
  /** 单位成本估算（编排层 checkBudget 熔断的单价输入；Mock 按 jobType 定价） */
  estimateCost(input: GenerationProviderInput): number
  generate(input: GenerationProviderInput): Promise<GenerationProviderOutput>
}

/** Mock 单价卡（成本熔断与 actualCost 记账的单源；P9-1 真实供应商替换为真实报价） */
const MOCK_UNIT_PRICE: Record<GenerationJobType, number> = {
  image: 0.2,
  video: 1,
  voice: 0.3,
  subtitle: 0.05,
  cover: 0.1,
  compose: 0.2,
}

/** FNV-1a 32 位：确定性产出种子（同输入同输出，无外部依赖） */
function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function excerpt(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

/** 快照 providerOptions.mock 解析（白名单字段 + 边界钳制，未知字段忽略） */
export function readMockProviderOptions(inputSnapshot: Record<string, unknown>): MockProviderOptions {
  const options = inputSnapshot.providerOptions
  if (typeof options !== "object" || options === null) return {}
  const mock = (options as Record<string, unknown>).mock
  if (typeof mock !== "object" || mock === null) return {}
  const raw = mock as Record<string, unknown>
  const delayMs = readNumber(raw.delayMs)
  return {
    failOnce: raw.failOnce === true,
    delayMs: delayMs === null ? undefined : Math.min(10000, Math.max(0, Math.floor(delayMs))),
  }
}

function firstSnapshotText(
  inputSnapshot: Record<string, unknown>,
  keys: string[],
  fallback: string,
): string {
  for (const key of keys) {
    const value = readString(inputSnapshot[key])
    if (value !== null) return value
  }
  return fallback
}

function snapshotDurationSec(inputSnapshot: Record<string, unknown>): number {
  const value = readNumber(inputSnapshot.durationSec)
  return value === null ? 10 : Math.min(600, Math.max(1, value))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 确定性海报帧 SVG：1080x1920 竖版，配色由 seed（幂等键哈希）推导 */
function buildMockFrameSvg(
  input: GenerationProviderInput,
  headline: string,
  extraLines: string[],
): Buffer {
  const seed = fnv1a32(`${input.idempotencyKey}:${input.jobType}:${input.prompt}`)
  const hue = seed % 360
  const hueAlt = (hue + 48) % 360
  const lines = [
    headline,
    ...extraLines.map((line) => excerpt(line, 42)),
    excerpt(input.prompt, 40),
  ]
  const tspans = lines
    .map(
      (line, index) =>
        `    <text x="540" y="${820 + index * 96}" text-anchor="middle" font-size="${index === 0 ? 64 : 36}" fill="${index === 0 ? "hsl(240, 28%, 14%)" : "hsl(240, 20%, 30%)"}" font-family="sans-serif">${escapeXml(line)}</text>`,
    )
    .join("\n")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue}, 62%, 90%)"/>
      <stop offset="100%" stop-color="hsl(${hueAlt}, 55%, 58%)"/>
    </linearGradient>
  </defs>
  <rect width="1080" height="1920" fill="url(#bg)"/>
  <rect x="40" y="40" width="1000" height="1840" fill="none" stroke="hsl(0, 0%, 100%)" stroke-opacity="0.55" stroke-width="4" rx="24"/>
${tspans}
  <text x="540" y="1830" text-anchor="middle" font-size="28" fill="hsl(0, 0%, 100%)" font-family="sans-serif">DeterministicMockProvider · mock-v1 · ${escapeXml(input.jobType)}</text>
</svg>`
  return Buffer.from(svg, "utf8")
}

/** 确定性 WebVTT：captionLines 逐行成 cue，时长基准 durationSec */
function buildMockWebVtt(input: GenerationProviderInput): Buffer {
  const raw = input.inputSnapshot.captionLines
  const lines = Array.isArray(raw)
    ? raw.map((line) => readString(line)).filter((line): line is string => line !== null)
    : []
  const cues = lines.length > 0 ? lines : [excerpt(input.prompt, 60)]
  const durationSec = snapshotDurationSec(input.inputSnapshot)
  const per = durationSec / cues.length
  const fmt = (sec: number): string => {
    const clamped = Math.max(0, sec)
    const h = String(Math.floor(clamped / 3600)).padStart(2, "0")
    const m = String(Math.floor((clamped % 3600) / 60)).padStart(2, "0")
    const s = String(Math.floor(clamped % 60)).padStart(2, "0")
    const ms = String(Math.floor((clamped % 1) * 1000)).padStart(3, "0")
    return `${h}:${m}:${s}.${ms}`
  }
  const body = cues
    .map((line, index) => {
      const start = index * per
      const end = index === cues.length - 1 ? durationSec : (index + 1) * per
      return `${fmt(start)} --> ${fmt(end)}\n${line}`
    })
    .join("\n\n")
  return Buffer.from(`WEBVTT\n\n${body}\n`, "utf8")
}

/** 确定性转写文本：voiceoverText 优先，缺省回退 prompt（Mock 不产真实音频） */
function buildMockTranscript(input: GenerationProviderInput): Buffer {
  const voiceover = firstSnapshotText(input.inputSnapshot, ["voiceoverText", "transcript"], input.prompt)
  const text = [
    "[DeterministicMockProvider transcript]",
    `jobType: ${input.jobType}`,
    `jobId: ${input.jobId}`,
    `durationSec: ${snapshotDurationSec(input.inputSnapshot)}`,
    "",
    voiceover,
    "",
  ].join("\n")
  return Buffer.from(text, "utf8")
}

/** 确定性合成 manifest：components（相关 Job/Asset 引用）原样入单，JSON 序列化键序稳定 */
function buildMockComposeManifest(input: GenerationProviderInput): Buffer {
  const components = input.inputSnapshot.components
  const manifest = {
    manifestVersion: "mock-v1",
    jobType: input.jobType,
    provider: DETERMINISTIC_MOCK_PROVIDER_ID,
    providerVersion: "mock-v1",
    jobId: input.jobId,
    idempotencyKey: input.idempotencyKey,
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    components: Array.isArray(components) ? components : [],
  }
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8")
}

const failOnceSeen = new Set<string>()

/** Mock 全 jobType 统一模型 id（M3-B 落库 model 行为保持不变：全映射 mock-model-v1） */
const MOCK_DEFAULT_MODELS: Record<GenerationJobType, string> = {
  image: MOCK_GENERATION_MODEL,
  video: MOCK_GENERATION_MODEL,
  voice: MOCK_GENERATION_MODEL,
  subtitle: MOCK_GENERATION_MODEL,
  cover: MOCK_GENERATION_MODEL,
  compose: MOCK_GENERATION_MODEL,
}

export const deterministicMockProvider: GenerationProvider = {
  name: DETERMINISTIC_MOCK_PROVIDER_ID,
  providerVersion: "mock-v1",
  supportedJobTypes: GENERATION_JOB_TYPES,
  defaultModels: MOCK_DEFAULT_MODELS,

  estimateCost(input: GenerationProviderInput): number {
    return MOCK_UNIT_PRICE[input.jobType]
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!deterministicMockProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${DETERMINISTIC_MOCK_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }

    const mock = readMockProviderOptions(input.inputSnapshot)
    if (mock.delayMs && mock.delayMs > 0) {
      await sleep(mock.delayMs)
    }

    // 失败注入（按幂等键记忆首次）：首次抛错、重试成功，验证重试链路
    if (mock.failOnce && !failOnceSeen.has(input.idempotencyKey)) {
      failOnceSeen.add(input.idempotencyKey)
      throw new AppException(
        "PROVIDER_MOCK_FAIL_INJECTED",
        "Mock 供应商注入失败（failOnce）：本次为首次调用",
        502,
      )
    }

    const shotId = readString(input.inputSnapshot.shotId)
    const templateId = readString(input.inputSnapshot.templateId)
    const fallbackNegative = input.negativePrompt || NEGATIVE_PROMPT_BASE
    const referenceCount = readReferenceImages(input).length

    switch (input.jobType) {
      case "image":
      case "cover":
      case "video": {
        const headline = input.jobType === "cover" ? "COVER" : input.jobType.toUpperCase()
        const extra = [
          shotId ? `shot: ${shotId}` : "",
          templateId ? `template: ${templateId}` : "",
          referenceCount > 0 ? `refs: ${referenceCount}` : "",
        ]
          .filter((line) => line.length > 0)
        return {
          buffer: buildMockFrameSvg({ ...input, negativePrompt: fallbackNegative }, headline, extra),
          contentType: "image/svg+xml",
          fileExtension: "svg",
        }
      }
      case "subtitle":
        return { buffer: buildMockWebVtt(input), contentType: "text/vtt", fileExtension: "vtt" }
      case "voice":
        return { buffer: buildMockTranscript(input), contentType: "text/plain", fileExtension: "txt" }
      case "compose":
        return {
          buffer: buildMockComposeManifest({ ...input, negativePrompt: fallbackNegative }),
          contentType: "application/json",
          fileExtension: "json",
        }
    }
  },
}

/** 供应商注册表（P9：确定性 Mock + 智谱 CogView-4/CogVideoX/GLM 字幕 + MiniMax T2A + ffmpeg 合成 + OpenAI GPT Image + 字节 Seedance；后续供应商在此扩展） */
const GENERATION_PROVIDER_REGISTRY: Readonly<Record<string, GenerationProvider>> = {
  [DETERMINISTIC_MOCK_PROVIDER_ID]: deterministicMockProvider,
  [ZHIPU_COGVIEW_PROVIDER_ID]: zhipuCogViewProvider,
  [MINIMAX_T2A_PROVIDER_ID]: minimaxT2aProvider,
  [ZHIPU_COGVIDEOX_PROVIDER_ID]: zhipuCogVideoXProvider,
  [ZHIPU_SMART_CAPTION_PROVIDER_ID]: zhipuSmartCaptionProvider,
  [FFMPEG_COMPOSE_PROVIDER_ID]: ffmpegComposeProvider,
  [OPENAI_IMAGES_PROVIDER_ID]: openaiImagesProvider,
  [BYTEPLUS_SEEDANCE_PROVIDER_ID]: byteplusSeedanceProvider,
}

/** 供应商路由：按 provider id 取供应商（未知 id fail-fast；编排层按落库 id 回查依赖此兼容） */
export function getGenerationProvider(providerId: string): GenerationProvider {
  const provider = GENERATION_PROVIDER_REGISTRY[providerId]
  if (!provider) {
    throw new AppException("PROVIDER_NOT_FOUND", `未知的生成供应商：${providerId}`, 400)
  }
  return provider
}

/**
 * 按 jobType 解析供应商（P9-1 路由缝）：
 * 显式 providerId（单任务级覆写）> GENERATION_PROVIDER_{JOBTYPE}（env 开关，如
 * GENERATION_PROVIDER_IMAGE=zhipu-cogview-4）> deterministic-mock（缺省即回滚态——
 * 不配置任何开关时 M3-B 行为逐字节不变）。
 * env 配置未知 id 或供应商不支持该 jobType 时 fail-fast 抛错，绝不静默回退 mock。
 */
export function resolveProviderForJobType(
  jobType: GenerationJobType,
  providerId?: string,
): GenerationProvider {
  const requested = providerId?.trim()
  const configured = process.env[`GENERATION_PROVIDER_${jobType.toUpperCase()}`]?.trim()
  const resolvedId = requested && requested.length > 0 ? requested : configured
  if (!resolvedId) return deterministicMockProvider

  const provider = getGenerationProvider(resolvedId)
  if (!provider.supportedJobTypes.includes(jobType)) {
    throw new AppException(
      "PROVIDER_UNSUPPORTED_JOB_TYPE",
      `供应商 ${resolvedId} 不支持 jobType=${jobType}`,
      400,
    )
  }
  return provider
}
