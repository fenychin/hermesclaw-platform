// @vitest-environment node
/**
 * MiniMax T2A 语音合成供应商单测（P9-1 单测先行）
 *
 * stub 全局 fetch 驱动真实 generate 路径，覆盖：
 * - 契约：voice 专属 + 默认模型 speech-2.8-hd
 * - 计费字符数规则：1 汉字计 2 字符，ASCII 与空白计 1
 * - estimateCost：字符数 × 3.5 元/万字符（只依赖 prompt——编排层 estimate 阶段
 *   inputSnapshot 为空，voiceoverText 不可用，prompt 在 estimate 时已定稿）
 * - 成功：HTTP 200 且 base_resp.status_code === 0 且 data.audio hex → mp3 Buffer
 * - 业务失败（status_code 非 0 / 结构异常）≠ 成功 → PROVIDER_UPSTREAM_FAILED 502
 * - 凭据缺失 → PROVIDER_CREDENTIALS_MISSING 503；voiceId 可由 inputSnapshot 覆盖
 * - MINIMAX_T2A_URL 覆盖端点（国内 api.minimax.chat / 国际 api.minimax.io 切换）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  MINIMAX_T2A_DEFAULT_MODEL,
  MINIMAX_T2A_PROVIDER_ID,
  countT2aBillableCharacters,
  minimaxT2aProvider,
} from "../minimax-t2a-provider"
import type { GenerationProviderInput } from "../../generation-provider"

const HEX_AUDIO = "00ff10"
const AUDIO_BYTES = Buffer.from(HEX_AUDIO, "hex")

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-test-2",
    workspaceId: "ws-test-1",
    jobType: "voice",
    prompt: "你好世界",
    negativePrompt: "",
    inputSnapshot: {},
    idempotencyKey: "idem-test-2",
    ...overrides,
  }
}

function t2aResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function successPayload() {
  return {
    data: { audio: HEX_AUDIO, status: 2 },
    extra_info: { usage_characters: 8, audio_length: 1, audio_size: 96 },
    base_resp: { status_code: 0, status_msg: "success" },
  }
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("minimax-t2a provider（P9-1）", () => {
  beforeEach(() => {
    process.env.MINIMAX_API_KEY = "test-minimax-key"
    delete process.env.MINIMAX_T2A_URL
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.MINIMAX_API_KEY
    delete process.env.MINIMAX_T2A_URL
  })

  it("契约：voice 专属 + 默认模型 speech-2.8-hd", () => {
    expect(minimaxT2aProvider.name).toBe(MINIMAX_T2A_PROVIDER_ID)
    expect(minimaxT2aProvider.name).toBe("minimax-t2a")
    expect(minimaxT2aProvider.providerVersion).toBe("1")
    expect(minimaxT2aProvider.supportedJobTypes).toEqual(["voice"])
    expect(minimaxT2aProvider.defaultModels).toEqual({ voice: MINIMAX_T2A_DEFAULT_MODEL })
    expect(MINIMAX_T2A_DEFAULT_MODEL).toBe("speech-2.8-hd")
  })

  it("计费字符数：1 汉字计 2 字符，ASCII 与空白计 1", () => {
    expect(countT2aBillableCharacters("你好世界")).toBe(8)
    expect(countT2aBillableCharacters("hello")).toBe(5)
    expect(countT2aBillableCharacters("你好 world")).toBe(10)
    expect(countT2aBillableCharacters("")).toBe(0)
  })

  it("estimateCost：字符数 × 3.5 元/万字符（estimate 阶段仅 prompt 可用即可精确）", () => {
    expect(minimaxT2aProvider.estimateCost(makeInput())).toBeCloseTo((8 / 10000) * 3.5, 12)
    expect(minimaxT2aProvider.estimateCost(makeInput({ prompt: "hello" }))).toBeCloseTo(
      (5 / 10000) * 3.5,
      12,
    )
  })

  it("generate 成功：默认端点 api.minimax.chat/v1/t2a_v2，请求体含 model/voice_setting/audio_setting/output_format=hex，输出 mp3 Buffer", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return t2aResponse(successPayload())
      }),
    )

    const output = await minimaxT2aProvider.generate(makeInput())

    expect(calls).toHaveLength(1)
    const call = calls[0] as { url: string; init?: RequestInit }
    expect(call.url).toBe("https://api.minimax.chat/v1/t2a_v2")
    expect(call.init?.method).toBe("POST")
    expect((call.init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-minimax-key",
    )
    expect(call.init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(String(call.init?.body))).toEqual({
      model: "speech-2.8-hd",
      text: "你好世界",
      voice_setting: { voice_id: "male-qn-qingse", speed: 1, vol: 1, pitch: 0 },
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
      output_format: "hex",
    })
    expect(output.buffer.equals(AUDIO_BYTES)).toBe(true)
    expect(output.contentType).toBe("audio/mpeg")
    expect(output.fileExtension).toBe("mp3")
  })

  it("inputSnapshot.voiceId 覆盖默认音色", async () => {
    let body: Record<string, unknown> = {}
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>
        return t2aResponse(successPayload())
      }),
    )

    await minimaxT2aProvider.generate(makeInput({ inputSnapshot: { voiceId: "female-shaonv" } }))

    expect((body.voice_setting as Record<string, unknown>).voice_id).toBe("female-shaonv")
  })

  it("MINIMAX_T2A_URL 覆盖端点（国内/国际站切换用）", async () => {
    process.env.MINIMAX_T2A_URL = "https://api.minimax.io/v1/t2a_v2"
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input))
        return t2aResponse(successPayload())
      }),
    )

    await minimaxT2aProvider.generate(makeInput())

    expect(calls[0]).toContain("api.minimax.io")
  })

  it("HTTP 200 但 base_resp.status_code 非 0 → PROVIDER_UPSTREAM_FAILED 502（业务失败不得当成功）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => t2aResponse({ base_resp: { status_code: 1004, status_msg: "invalid param" } })),
    )

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.httpStatus).toBe(502)
    expect(appError.message).toContain("1004")
    expect(appError.message).toContain("invalid param")
  })

  it("base_resp 结构缺失 → PROVIDER_UPSTREAM_FAILED（响应结构异常按上游失败处理）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => t2aResponse({ data: { audio: HEX_AUDIO } })))

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.message).toContain("status_code")
  })

  it("data.audio 缺失 → PROVIDER_UPSTREAM_FAILED", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => t2aResponse({ base_resp: { status_code: 0, status_msg: "success" } })),
    )

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.message).toContain("audio")
  })

  it("上游 HTTP 401 → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => t2aResponse({ base_resp: { status_code: 401 } }, 401)),
    )

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.httpStatus).toBe(502)
    expect(appError.message).toContain("401")
  })

  it("缺少 MINIMAX_API_KEY → PROVIDER_CREDENTIALS_MISSING 503（未发网络请求）", async () => {
    delete process.env.MINIMAX_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(appError.httpStatus).toBe(503)
    expect(appError.message).toContain("MINIMAX_API_KEY")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("不支持的 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE（未发请求）", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = await errorOf(() => minimaxT2aProvider.generate(makeInput({ jobType: "image" })))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(appError.httpStatus).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
