import { AppException } from "@/lib/server/exceptions"

import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * 智谱 GLM-4-Flash 智能断句字幕供应商（P9-2：subtitle 真实化）
 *
 * 官方端点：POST {ZHIPU_BASE_URL}/chat/completions（system 断句指令 + user 原文，
 * temperature 0.2 低随机性）→ choices[0].message.content 期望 {"cues": [...]} JSON
 * （容忍 ```json 围栏）→ 本地字符加权计时生产 WEBVTT Buffer。
 * - 凭据：ZHIPU_API_KEY（与 llm-provider / cogview / cogvideox 复用同一变量，.env 单源）
 * - 端点覆盖：ZHIPU_BASE_URL（同一约定）
 * - 计价：glm-4-flash 官方免费档，estimateCost 恒 0
 * - 断句防线（GLM 失控本地兜底）：cues 为空按 。！？标点切分原文；单条超 CUE_MAX
 *   按 LINE_MAX 硬切多条独立 cue；行宽/行数由本地排版保证（每 cue ≤2 行、每行 ≤16 字符）
 * - 计时：按字符数加权铺满 durationSec（inputSnapshot.providerOptions.durationSec，
 *   缺省 10s，钳制 [1, 600]），首条 0 起点、末条精确覆盖到片尾
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；不支持
 *   jobType PROVIDER_UNSUPPORTED_JOB_TYPE 400；非法 JSON / HTTP 失败 / 网络异常
 *   PROVIDER_UPSTREAM_FAILED 502（消息含状态码与响应摘要）
 */

export const ZHIPU_SMART_CAPTION_PROVIDER_ID = "zhipu-smart-caption"
export const GLM_CAPTION_DEFAULT_MODEL = "glm-4-flash-250414"
export const ZHIPU_SMART_CAPTION_CUE_MAX_CHARS = 32
export const ZHIPU_SMART_CAPTION_LINE_MAX_CHARS = 16

const CAPTION_DEFAULT_DURATION_SEC = 10
const CAPTION_MIN_DURATION_SEC = 1
const CAPTION_MAX_DURATION_SEC = 600
const CAPTION_TEMPERATURE = 0.2
const CAPTION_TIMEOUT_MS = 30_000
const CAPTION_DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
const RESPONSE_EXCERPT_MAX = 500

const CAPTION_SYSTEM_PROMPT = [
  "你是短视频字幕断句引擎。把用户给出的文案切分为逐条显示的字幕片段：",
  "1) 按语义自然停顿断句，宁短勿长；2) 每条不超过 32 个字符；3) 去掉句末标点；",
  '4) 只输出 JSON：{"cues": ["片段一", "片段二"]}，不要输出任何解释或代码块围栏。',
].join("")

interface CaptionProviderOptions {
  durationSec?: unknown
}

interface ChatCompletionsPayload {
  choices?: { message?: { content?: unknown } }[] | null
}

function requireCredentials(): string {
  const apiKey = process.env.ZHIPU_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "智谱 GLM 字幕断句凭据缺失：请配置 ZHIPU_API_KEY（与 llm-provider 共用同一变量）",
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

function readProviderOptions(snapshot: Record<string, unknown>): CaptionProviderOptions {
  const options = snapshot.providerOptions
  return options && typeof options === "object" ? (options as CaptionProviderOptions) : {}
}

/** 剥离 GLM 偶发附带的 ```json 代码块围栏 */
function stripCodeFence(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith("```")) {
    return text
  }
  const withoutOpening = text.replace(/^```[a-zA-Z]*\s*/, "")
  return withoutOpening.replace(/```\s*$/, "").trim()
}

/** 宽松 JSON 解析：直接解析失败时截取首尾大括号之间内容重试 */
function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf("{")
    const end = text.lastIndexOf("}")
    if (start < 0 || end <= start) {
      return null
    }
    try {
      return JSON.parse(text.slice(start, end + 1))
    } catch {
      return null
    }
  }
}

/** 解析 {"cues": [...]}：结构非法 → null；cues 为空数组 → []（调用方走本地兜底） */
function parseCues(raw: string): string[] | null {
  const payload = parseJsonLoose(stripCodeFence(raw))
  if (!payload || typeof payload !== "object") {
    return null
  }
  const cues = (payload as { cues?: unknown }).cues
  if (!Array.isArray(cues)) {
    return null
  }
  return cues
    .filter((cue): cue is string => typeof cue === "string" && cue.trim().length > 0)
    .map((cue) => cue.trim())
}

/** 本地标点切分兜底（GLM 返回空 cues 时按句末标点切原文） */
function splitFallbackCues(prompt: string): string[] {
  return prompt
    .split(/[。！？]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
}

/** 单条超 CUE_MAX → 按 LINE_MAX 硬切多条独立 cue（每条单行，防 GLM 失控） */
function hardSplitCue(cue: string): string[] {
  if (cue.length <= ZHIPU_SMART_CAPTION_CUE_MAX_CHARS) {
    return [cue]
  }
  const chunks: string[] = []
  for (let start = 0; start < cue.length; start += ZHIPU_SMART_CAPTION_LINE_MAX_CHARS) {
    chunks.push(cue.slice(start, start + ZHIPU_SMART_CAPTION_LINE_MAX_CHARS))
  }
  return chunks
}

/** cue 内二次排版：≤16 字符单行；17–32 字符均分两行（每行 ≤16） */
function wrapCueLines(cue: string): string[] {
  if (cue.length <= ZHIPU_SMART_CAPTION_LINE_MAX_CHARS) {
    return [cue]
  }
  const mid = Math.ceil(cue.length / 2)
  return [cue.slice(0, mid), cue.slice(mid)]
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0")
}

function formatTimestamp(ms: number): string {
  const safeMs = Math.max(0, ms)
  const millis = safeMs % 1000
  const totalSeconds = Math.floor(safeMs / 1000)
  const seconds = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60) % 60
  const hours = Math.floor(totalSeconds / 3600)
  return `${padNumber(hours, 2)}:${padNumber(minutes, 2)}:${padNumber(seconds, 2)}.${padNumber(millis, 3)}`
}

export const zhipuSmartCaptionProvider: GenerationProvider = {
  name: ZHIPU_SMART_CAPTION_PROVIDER_ID,
  providerVersion: "1",
  supportedJobTypes: ["subtitle"],
  defaultModels: { subtitle: GLM_CAPTION_DEFAULT_MODEL },

  estimateCost(_input: GenerationProviderInput): number {
    return 0
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!zhipuSmartCaptionProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${ZHIPU_SMART_CAPTION_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const options = readProviderOptions(input.inputSnapshot)
    const rawDurationSec =
      typeof options.durationSec === "number" && Number.isFinite(options.durationSec)
        ? options.durationSec
        : CAPTION_DEFAULT_DURATION_SEC
    const durationSec = Math.min(
      CAPTION_MAX_DURATION_SEC,
      Math.max(CAPTION_MIN_DURATION_SEC, rawDurationSec),
    )

    const baseUrl = process.env.ZHIPU_BASE_URL?.trim() || CAPTION_DEFAULT_BASE_URL
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GLM_CAPTION_DEFAULT_MODEL,
        messages: [
          { role: "system", content: CAPTION_SYSTEM_PROMPT },
          { role: "user", content: input.prompt },
        ],
        temperature: CAPTION_TEMPERATURE,
      }),
      signal: AbortSignal.timeout(CAPTION_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `智谱 GLM 字幕断句请求失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!response.ok) {
      throw upstreamFailure(
        `智谱 GLM 字幕断句请求失败：HTTP ${response.status}，响应：${await responseExcerpt(response)}`,
      )
    }
    const payload = (await response.json().catch(() => null)) as ChatCompletionsPayload | null
    const content = payload?.choices?.[0]?.message?.content
    if (typeof content !== "string") {
      throw upstreamFailure(
        `智谱 GLM 字幕断句响应缺少 choices[0].message.content：${JSON.stringify(payload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }
    const parsedCues = parseCues(content)
    if (parsedCues === null) {
      throw upstreamFailure(
        `智谱 GLM 字幕断句输出非法（期望 {"cues": [...]}）：${content.slice(0, RESPONSE_EXCERPT_MAX)}`,
      )
    }
    const cues = parsedCues.length > 0 ? parsedCues : splitFallbackCues(input.prompt)
    const segmented = cues.flatMap((cue) => hardSplitCue(cue))
    if (segmented.length === 0) {
      return { buffer: Buffer.from("WEBVTT", "utf8"), contentType: "text/vtt", fileExtension: "vtt" }
    }

    const totalChars = segmented.reduce((sum, cue) => sum + cue.length, 0)
    const boundaries: number[] = [0]
    let cumChars = 0
    for (const cue of segmented) {
      cumChars += cue.length
      boundaries.push(Math.round((durationSec * cumChars * 1000) / totalChars))
    }
    boundaries[boundaries.length - 1] = Math.round(durationSec * 1000)
    for (let index = 1; index < boundaries.length; index++) {
      if (boundaries[index] <= boundaries[index - 1]) {
        boundaries[index] = boundaries[index - 1] + 1
      }
    }

    const blocks = segmented.map((cue, index) => {
      const timing = `${formatTimestamp(boundaries[index])} --> ${formatTimestamp(boundaries[index + 1])}`
      return `${index + 1}\n${timing}\n${wrapCueLines(cue).join("\n")}`
    })
    const vtt = ["WEBVTT", ...blocks].join("\n\n")
    return { buffer: Buffer.from(vtt, "utf8"), contentType: "text/vtt", fileExtension: "vtt" }
  },
}
