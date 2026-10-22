// @vitest-environment node
/**
 * 智谱 GLM-4-Flash 智能断句字幕供应商单测（P9-2 单测先行）
 *
 * stub 全局 fetch 驱动真实 generate 路径，覆盖：
 * - 契约：subtitle 专属 + 默认模型 glm-4-flash-250414（官方免费档）
 * - estimateCost：0 元（免费模型，常数）
 * - 成功：POST /chat/completions（system 断句指令 + user 原文）→ cues JSON →
 *   本地字符加权计时 → 生产级 WEBVTT Buffer
 * - VTT 结构：WEBVTT 头 / cue 序号 / HH:MM:SS.mmm 时间戳 / 单调递增 /
 *   首条 0 起点 / 末条覆盖 durationSec / 每行 ≤16 字符 / 每 cue ≤2 行
 * - providerOptions.durationSec：缺省 10、钳制 [1, 600]
 * - GLM 输出 ```json 围栏 → 剥围栏解析；cues 空数组 → 本地标点切分兜底；
 *   单条 cue 超 32 字符 → 按 16 字硬切多条（GLM 失控防御）
 * - 非法 JSON / HTTP 4xx → PROVIDER_UPSTREAM_FAILED 502
 * - 凭据缺失 → PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）
 * - 不支持 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE 400
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  GLM_CAPTION_DEFAULT_MODEL,
  ZHIPU_SMART_CAPTION_PROVIDER_ID,
  ZHIPU_SMART_CAPTION_CUE_MAX_CHARS,
  ZHIPU_SMART_CAPTION_LINE_MAX_CHARS,
  zhipuSmartCaptionProvider,
} from "../zhipu-smart-caption-provider"
import type { GenerationProviderInput } from "../../generation-provider"

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-test-sub-1",
    workspaceId: "ws-test-1",
    jobType: "subtitle",
    prompt: "第一句旁白内容。第二句旁白内容！第三句旁白内容？",
    negativePrompt: "",
    inputSnapshot: {},
    idempotencyKey: "idem-test-sub-1",
    ...overrides,
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function glmContent(content: string): Response {
  return jsonResponse({
    id: "chatcmpl-caption-1",
    model: GLM_CAPTION_DEFAULT_MODEL,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  })
}

function cuesContent(cues: string[]): Response {
  return glmContent(JSON.stringify({ cues }))
}

/** 极简 VTT 解析：按空行分块，块内 [序号, 时间戳行, ...文本行] */
function parseVtt(buffer: Buffer): { index: number; timing: string; lines: string[] }[] {
  const text = buffer.toString("utf8")
  expect(text.startsWith("WEBVTT")).toBe(true)
  return text
    .split("\n\n")
    .filter((block) => block.trim().length > 0 && !block.startsWith("WEBVTT"))
    .map((block) => {
      const rows = block.split("\n")
      return { index: Number(rows[0]), timing: rows[1] ?? "", lines: rows.slice(2) }
    })
}

const TIMESTAMP_RE = /^\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}$/

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("zhipu-smart-caption provider（P9-2）", () => {
  beforeEach(() => {
    process.env.ZHIPU_API_KEY = "test-zhipu-key"
    delete process.env.ZHIPU_BASE_URL
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.ZHIPU_API_KEY
    delete process.env.ZHIPU_BASE_URL
  })

  it("契约：subtitle 专属 + 默认模型 glm-4-flash-250414 + 切分常量（cue ≤32 / 行 ≤16）", () => {
    expect(zhipuSmartCaptionProvider.name).toBe(ZHIPU_SMART_CAPTION_PROVIDER_ID)
    expect(zhipuSmartCaptionProvider.name).toBe("zhipu-smart-caption")
    expect(zhipuSmartCaptionProvider.providerVersion).toBe("1")
    expect(zhipuSmartCaptionProvider.supportedJobTypes).toEqual(["subtitle"])
    expect(zhipuSmartCaptionProvider.defaultModels).toEqual({
      subtitle: GLM_CAPTION_DEFAULT_MODEL,
    })
    expect(GLM_CAPTION_DEFAULT_MODEL).toBe("glm-4-flash-250414")
    expect(ZHIPU_SMART_CAPTION_CUE_MAX_CHARS).toBe(32)
    expect(ZHIPU_SMART_CAPTION_LINE_MAX_CHARS).toBe(16)
  })

  it("estimateCost：0 元（glm-4-flash 官方免费档）", () => {
    expect(zhipuSmartCaptionProvider.estimateCost(makeInput())).toBe(0)
    expect(zhipuSmartCaptionProvider.estimateCost(makeInput({ prompt: "很长".repeat(500) }))).toBe(0)
  })

  it("generate 成功：POST chat/completions（Bearer + model + system/user）→ cues JSON → VTT Buffer", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return cuesContent(["第一句旁白内容", "第二句旁白内容", "第三句旁白内容"])
      }),
    )

    const output = await zhipuSmartCaptionProvider.generate(makeInput())

    expect(calls).toHaveLength(1)
    const call = calls[0] as { url: string; init?: RequestInit }
    expect(call.url).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions")
    expect(call.init?.method).toBe("POST")
    expect((call.init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-zhipu-key",
    )
    const body = JSON.parse(String(call.init?.body)) as {
      model: string
      messages: { role: string; content: string }[]
      temperature: number
    }
    expect(body.model).toBe("glm-4-flash-250414")
    expect(body.temperature).toBe(0.2)
    expect(body.messages).toHaveLength(2)
    expect(body.messages[0]?.role).toBe("system")
    expect(body.messages[1]?.role).toBe("user")
    expect(body.messages[1]?.content).toContain("第一句旁白内容")

    expect(output.contentType).toBe("text/vtt")
    expect(output.fileExtension).toBe("vtt")

    const cues = parseVtt(output.buffer)
    expect(cues).toHaveLength(3)
    expect(cues.map((c) => c.index)).toEqual([1, 2, 3])
    expect(cues[2]?.lines.join()).toContain("第三句旁白内容")
  })

  it("VTT 结构：时间戳格式合法、单调递增、首条 0 起点、末条覆盖 durationSec、行宽 ≤16 且每 cue ≤2 行", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => cuesContent(["短句一", "这是一条十五个字的测试字幕行", "短句三"])),
    )

    const output = await zhipuSmartCaptionProvider.generate(makeInput())
    const cues = parseVtt(output.buffer)

    expect(cues.length).toBeGreaterThanOrEqual(3)
    let prevEnd = -1
    for (const cue of cues) {
      expect(TIMESTAMP_RE.test(cue.timing)).toBe(true)
      const [startRaw, endRaw] = cue.timing.split(" --> ") as [string, string]
      const start = toSeconds(startRaw)
      const end = toSeconds(endRaw)
      expect(start).toBeGreaterThanOrEqual(prevEnd)
      expect(end).toBeGreaterThan(start)
      expect(cue.lines.length).toBeLessThanOrEqual(2)
      for (const line of cue.lines) {
        expect(line.length).toBeLessThanOrEqual(ZHIPU_SMART_CAPTION_LINE_MAX_CHARS)
        expect(line.length).toBeGreaterThan(0)
      }
      prevEnd = end
    }

    expect(toSeconds(cues[0]?.timing.split(" --> ")[0] ?? "")).toBe(0)
    const lastCue = cues[cues.length - 1]
    const lastEnd = toSeconds((lastCue?.timing ?? "").split(" --> ")[1] ?? "")
    expect(lastEnd).toBeGreaterThanOrEqual(9.5)
    expect(lastEnd).toBeLessThanOrEqual(10.5)
  })

  it("providerOptions.durationSec：缺省 10 / 覆盖 30 / 钳制下限 1 与上限 600", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => cuesContent(["一", "二"])),
    )

    const durationEndOf = async (
      providerOptions: Record<string, unknown>,
    ): Promise<number> => {
      const output = await zhipuSmartCaptionProvider.generate(
        makeInput({ inputSnapshot: { providerOptions } }),
      )
      const cues = parseVtt(output.buffer)
      return toSeconds((cues[cues.length - 1]?.timing ?? "").split(" --> ")[1] ?? "")
    }

    expect(await durationEndOf({})).toBeLessThanOrEqual(10.5)
    expect(await durationEndOf({ durationSec: 30 })).toBeGreaterThanOrEqual(29.5)
    expect(await durationEndOf({ durationSec: 0 })).toBeLessThanOrEqual(1.5)
    expect(await durationEndOf({ durationSec: 1000 })).toBeGreaterThanOrEqual(599)
  })

  it("GLM 输出 ```json 围栏 → 剥围栏解析成功", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => glmContent('```json\n{"cues": ["围栏一", "围栏二"]}\n```')),
    )

    const output = await zhipuSmartCaptionProvider.generate(makeInput())
    const cues = parseVtt(output.buffer)
    expect(cues).toHaveLength(2)
    expect(cues[0]?.lines.join()).toContain("围栏一")
  })

  it("cues 空数组 → 本地标点切分兜底（按 。！？分割原 prompt）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => cuesContent([])))

    const output = await zhipuSmartCaptionProvider.generate(makeInput())
    const cues = parseVtt(output.buffer)

    expect(cues).toHaveLength(3)
    expect(cues[0]?.lines.join()).toContain("第一句旁白内容")
    expect(cues[1]?.lines.join()).toContain("第二句旁白内容")
    expect(cues[2]?.lines.join()).toContain("第三句旁白内容")
  })

  it("单条 cue 超 32 字符 → 按 16 字硬切多条（GLM 失控防御）", async () => {
    const longCue = "超长字幕".repeat(10)
    expect(longCue.length).toBe(40)
    vi.stubGlobal("fetch", vi.fn(async () => cuesContent([longCue])))

    const output = await zhipuSmartCaptionProvider.generate(makeInput())
    const cues = parseVtt(output.buffer)

    expect(cues.length).toBeGreaterThanOrEqual(3)
    for (const cue of cues) {
      expect(cue.lines.join("").length).toBeLessThanOrEqual(ZHIPU_SMART_CAPTION_CUE_MAX_CHARS)
      expect(cue.lines.length).toBeLessThanOrEqual(2)
    }
  })

  it("GLM 返回非法 JSON → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => glmContent("抱歉，我无法按要求输出。")))

    const error = (await errorOf(() =>
      zhipuSmartCaptionProvider.generate(makeInput()),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
  })

  it("HTTP 401 → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: { message: "鉴权失败" } }, 401)))

    const error = (await errorOf(() =>
      zhipuSmartCaptionProvider.generate(makeInput()),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
  })

  it("缺少 ZHIPU_API_KEY → PROVIDER_CREDENTIALS_MISSING 503（未发网络请求）", async () => {
    delete process.env.ZHIPU_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() =>
      zhipuSmartCaptionProvider.generate(makeInput()),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(error.httpStatus).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("不支持 jobType=voice → PROVIDER_UNSUPPORTED_JOB_TYPE 400（不发网络请求）", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() =>
      zhipuSmartCaptionProvider.generate(makeInput({ jobType: "voice" })),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(error.httpStatus).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

function toSeconds(raw: string): number {
  const [hh, mm, ssms] = raw.split(":")
  const [ss, ms] = (ssms ?? "0.000").split(".")
  return Number(hh) * 3600 + Number(mm) * 60 + Number(ss) + Number(`0.${ms ?? "0"}`)
}
