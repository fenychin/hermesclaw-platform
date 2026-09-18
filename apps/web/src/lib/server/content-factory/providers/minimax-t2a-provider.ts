import { AppException } from "@/lib/server/exceptions"

import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * MiniMax T2A v2 语音合成供应商（P9-1：voice 真实化）
 *
 * 官方端点：POST {MINIMAX_T2A_URL}（t2a_v2）；成功判据 base_resp.status_code === 0
 * 且 data.audio hex 存在 → hex 解码为 mp3 字节。
 * - 凭据：MINIMAX_API_KEY（与 llm-provider 复用同一变量，.env 单源）
 * - 端点覆盖：MINIMAX_T2A_URL（国内 api.minimax.chat / 国际 api.minimax.io 切换）
 * - 计价：speech-2.8-hd 官方公开价 3.5 元/万字符；1 汉字计 2 字符，ASCII/空白计 1。
 *   estimate 阶段 inputSnapshot 为空，故计费一律基于 prompt（estimate 时 prompt 已定稿）
 * - 音色：inputSnapshot.voiceId 覆盖，缺省 male-qn-qingse（青叔）
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；
 *   上游失败（HTTP 非 2xx / status_code 非 0 / 响应结构异常）PROVIDER_UPSTREAM_FAILED 502
 */

export const MINIMAX_T2A_PROVIDER_ID = "minimax-t2a"
export const MINIMAX_T2A_DEFAULT_MODEL = "speech-2.8-hd"

const MINIMAX_T2A_DEFAULT_URL = "https://api.minimax.chat/v1/t2a_v2"
const MINIMAX_T2A_DEFAULT_VOICE_ID = "male-qn-qingse"
const MINIMAX_T2A_PRICE_PER_10K_CHARS = 3.5
const MINIMAX_T2A_TIMEOUT_MS = 60_000
const RESPONSE_EXCERPT_MAX = 500

interface MinimaxT2aPayload {
  data?: { audio?: unknown } | null
  base_resp?: { status_code?: unknown; status_msg?: unknown } | null
}

export function countT2aBillableCharacters(text: string): number {
  let count = 0
  for (const char of text) {
    count += /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(char) ? 2 : 1
  }
  return count
}

function readSnapshotString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

async function responseExcerpt(response: Response): Promise<string> {
  const text = await response.text().catch(() => "")
  return text.slice(0, RESPONSE_EXCERPT_MAX)
}

function requireCredentials(): string {
  const apiKey = process.env.MINIMAX_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "MiniMax T2A 凭据缺失：请配置 MINIMAX_API_KEY（与 llm-provider 共用同一变量）",
      503,
    )
  }
  return apiKey
}

function upstreamFailure(message: string): AppException {
  return new AppException("PROVIDER_UPSTREAM_FAILED", message, 502)
}

export const minimaxT2aProvider: GenerationProvider = {
  name: MINIMAX_T2A_PROVIDER_ID,
  providerVersion: "1",
  supportedJobTypes: ["voice"],
  defaultModels: { voice: MINIMAX_T2A_DEFAULT_MODEL },

  estimateCost(input: GenerationProviderInput): number {
    return (countT2aBillableCharacters(input.prompt) / 10000) * MINIMAX_T2A_PRICE_PER_10K_CHARS
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!minimaxT2aProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${MINIMAX_T2A_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const url = process.env.MINIMAX_T2A_URL?.trim() || MINIMAX_T2A_DEFAULT_URL
    const voiceId = readSnapshotString(input.inputSnapshot.voiceId) ?? MINIMAX_T2A_DEFAULT_VOICE_ID

    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MINIMAX_T2A_DEFAULT_MODEL,
        text: input.prompt,
        voice_setting: { voice_id: voiceId, speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
        output_format: "hex",
      }),
      signal: AbortSignal.timeout(MINIMAX_T2A_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `MiniMax T2A 请求失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!response.ok) {
      throw upstreamFailure(
        `MiniMax T2A 请求失败：HTTP ${response.status}，响应：${await responseExcerpt(response)}`,
      )
    }

    const payload = (await response.json().catch(() => null)) as MinimaxT2aPayload | null
    const baseResp = payload?.base_resp
    if (
      typeof baseResp !== "object" ||
      baseResp === null ||
      typeof baseResp.status_code !== "number"
    ) {
      throw upstreamFailure(
        `MiniMax T2A 响应结构异常：缺少 base_resp.status_code，响应：${JSON.stringify(payload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }
    if (baseResp.status_code !== 0) {
      throw upstreamFailure(
        `MiniMax T2A 业务失败：status_code=${baseResp.status_code}，status_msg=${String(baseResp.status_msg ?? "unknown")}`,
      )
    }
    const audioHex = readSnapshotString(payload?.data?.audio)
    if (!audioHex) {
      throw upstreamFailure(
        `MiniMax T2A 响应缺少 data.audio（hex 音频）：${JSON.stringify(payload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }

    return {
      buffer: Buffer.from(audioHex, "hex"),
      contentType: "audio/mpeg",
      fileExtension: "mp3",
    }
  },
}
