// @vitest-environment node
/**
 * 智谱 CogVideoX-3 视频供应商单测（P9-2 单测先行）
 *
 * stub 全局 fetch 驱动真实 generate 路径，覆盖：
 * - 契约：video 专属 + 默认模型 cogvideox-3
 * - estimateCost：官方公开价 1 元/次，与输入无关（常数）
 * - 成功三跳：POST /videos/generations 创建任务 → GET /async-result/{id} 轮询 SUCCESS
 *   → GET 下载 video_result[0].url 字节 → video/mp4 Buffer（ftyp 魔数）
 * - prompt 官方上限 512 字符钳制；request_id 复用 idempotencyKey（幂等溯源）
 * - providerOptions：size/fps/duration/quality/with_audio 缺省与覆盖
 * - ZHIPU_BASE_URL 覆盖（与 llm-provider / cogview 同一约定）
 * - 轮询 FAIL / 轮询超时（480s 恒 PROCESSING）/ 创建 4xx / 下载失败 → PROVIDER_UPSTREAM_FAILED 502
 * - 凭据缺失 → PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）
 * - 不支持 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE 400
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  COGVIDEOX_DEFAULT_MODEL,
  COGVIDEOX_POLL_INTERVAL_MS,
  COGVIDEOX_POLL_TIMEOUT_MS,
  ZHIPU_COGVIDEOX_PROVIDER_ID,
  zhipuCogVideoXProvider,
} from "../zhipu-cogvideox-provider"
import type { GenerationProviderInput } from "../../generation-provider"

const TASK_ID = "task-cogvideox-1"
const VIDEO_URL = "https://sfile.chatglm.cn/testpath/cogvideox-out.mp4"
/** 最小合法 MP4 头：box size 24 + "ftyp" + "mp42"（魔数嗅探基准） */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
])

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-test-video-1",
    workspaceId: "ws-test-1",
    jobType: "video",
    prompt: "15 秒产品主图视频：工业级齿轮特写旋转，冷色调金属质感，明亮自然光",
    negativePrompt: "模糊",
    inputSnapshot: {},
    idempotencyKey: "idem-test-video-1",
    ...overrides,
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function videoDownload(contentType = "video/mp4"): Response {
  return new Response(MP4_BYTES, { status: 200, headers: { "content-type": contentType } })
}

function isCreateCall(url: string): boolean {
  return url.includes("/videos/generations")
}

function isPollCall(url: string): boolean {
  return url.includes("/async-result/")
}

function createPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: TASK_ID, task_status: "PROCESSING", ...overrides }
}

function pollPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TASK_ID,
    task_status: "SUCCESS",
    video_result: [{ url: VIDEO_URL, cover_image_url: `${VIDEO_URL}.jpg` }],
    ...overrides,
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

describe("zhipu-cogvideox provider（P9-2）", () => {
  beforeEach(() => {
    process.env.ZHIPU_API_KEY = "test-zhipu-key"
    delete process.env.ZHIPU_BASE_URL
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
    delete process.env.ZHIPU_API_KEY
    delete process.env.ZHIPU_BASE_URL
  })

  it("契约：video 专属 + 默认模型 cogvideox-3 + 轮询窗口小于编排层 600s 超时", () => {
    expect(zhipuCogVideoXProvider.name).toBe(ZHIPU_COGVIDEOX_PROVIDER_ID)
    expect(zhipuCogVideoXProvider.name).toBe("zhipu-cogvideox")
    expect(zhipuCogVideoXProvider.providerVersion).toBe("2")
    expect(zhipuCogVideoXProvider.supportedJobTypes).toEqual(["video"])
    expect(zhipuCogVideoXProvider.defaultModels).toEqual({ video: COGVIDEOX_DEFAULT_MODEL })
    expect(COGVIDEOX_DEFAULT_MODEL).toBe("cogvideox-3")
    expect(COGVIDEOX_POLL_TIMEOUT_MS).toBeLessThan(600_000)
    expect(COGVIDEOX_POLL_INTERVAL_MS).toBeGreaterThan(0)
  })

  it("estimateCost：官方价 1 元/次，与 prompt/jobType 无关（常数计价）", () => {
    expect(zhipuCogVideoXProvider.estimateCost(makeInput())).toBe(1)
    expect(zhipuCogVideoXProvider.estimateCost(makeInput({ prompt: "x" }))).toBe(1)
  })

  it("generate 成功：POST 创建 → GET 轮询 SUCCESS → GET 下载 mp4 Buffer（含 ftyp 魔数与 30s signal）", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )

    const output = await zhipuCogVideoXProvider.generate(makeInput())

    expect(calls).toHaveLength(3)
    const createCall = calls[0] as { url: string; init?: RequestInit }
    expect(createCall.url).toBe("https://open.bigmodel.cn/api/paas/v4/videos/generations")
    expect(createCall.init?.method).toBe("POST")
    expect((createCall.init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-zhipu-key",
    )
    expect(createCall.init?.signal).toBeInstanceOf(AbortSignal)

    const pollCall = calls[1] as { url: string; init?: RequestInit }
    expect(pollCall.url).toBe(`https://open.bigmodel.cn/api/paas/v4/async-result/${TASK_ID}`)
    expect(pollCall.init?.method).toBe("GET")

    const downloadCall = calls[2] as { url: string; init?: RequestInit }
    expect(downloadCall.url).toBe(VIDEO_URL)

    expect(output.buffer.equals(Buffer.from(MP4_BYTES))).toBe(true)
    expect(output.contentType).toBe("video/mp4")
    expect(output.fileExtension).toBe("mp4")
  })

  it("创建请求体：model/prompt(≤512 钳制)/quality/with_audio/size/fps/duration 缺省值 + request_id=idempotencyKey", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(
      makeInput({ prompt: "长".repeat(600), idempotencyKey: "idem-xyz-9" }),
    )

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>
    expect(body).toEqual({
      model: "cogvideox-3",
      prompt: "长".repeat(512),
      quality: "speed",
      with_audio: false,
      size: "1080x1920",
      fps: 30,
      duration: 5,
      request_id: "idem-xyz-9",
    })
  })

  it("providerOptions 覆盖：size/fps/duration/quality/with_audio 透传", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(
      makeInput({
        inputSnapshot: {
          providerOptions: {
            size: "1920x1080",
            fps: 60,
            duration: 10,
            quality: "quality",
            with_audio: true,
          },
        },
      }),
    )

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>
    expect(body.size).toBe("1920x1080")
    expect(body.fps).toBe(60)
    expect(body.duration).toBe(10)
    expect(body.quality).toBe("quality")
    expect(body.with_audio).toBe(true)
  })

  it("图生视频：referenceImages 首张作 image_url（data URL 原样透传），无参考图不带该字段", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )
    const dataUrl = "data:image/png;base64,aGVsbG8="
    const fallback = "data:image/jpeg;base64,Zm9v"

    await zhipuCogVideoXProvider.generate(
      makeInput({
        referenceImages: [
          { assetId: "asset-cover", kind: "template_cover", dataUrl },
          { assetId: "asset-product", kind: "product", dataUrl: fallback },
        ],
      }),
    )

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>
    expect(body.image_url).toBe(dataUrl)

    // 无参考图：请求体不含 image_url（纯文生视频行为逐字节不变）
    const plainCalls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        plainCalls.push({ url: String(input), init })
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )
    await zhipuCogVideoXProvider.generate(makeInput())
    const plainBody = JSON.parse(String(plainCalls[0]?.init?.body)) as Record<string, unknown>
    expect("image_url" in plainBody).toBe(false)
  })

  it("模型透传：providerOptions.model cogvideox* 生效，未知前缀回落 cogvideox-3", async () => {
    const createBodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isCreateCall(String(input))) {
          createBodies.push(JSON.parse(String(init?.body)))
          return jsonResponse(createPayload())
        }
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { model: "cogvideox-3-plus" } } }),
    )
    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { model: "not-a-video-model" } } }),
    )

    expect(createBodies[0]?.model).toBe("cogvideox-3-plus")
    expect(createBodies[1]?.model).toBe("cogvideox-3")
  })

  it("时长兼容：durationSec（studio 链路字段）生效，显式 duration 优先", async () => {
    const createBodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isCreateCall(String(input))) {
          createBodies.push(JSON.parse(String(init?.body)))
          return jsonResponse(createPayload())
        }
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { durationSec: 15 } } }),
    )
    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { duration: 10, durationSec: 15 } } }),
    )
    await zhipuCogVideoXProvider.generate(makeInput())

    expect(createBodies[0]?.duration).toBe(15)
    expect(createBodies[1]?.duration).toBe(10)
    expect(createBodies[2]?.duration).toBe(5)
  })

  it("比例映射：size 缺省时按 providerOptions.aspectRatio 映射官方分辨率；显式 size 优先", async () => {
    const createBodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isCreateCall(String(input))) {
          createBodies.push(JSON.parse(String(init?.body)))
          return jsonResponse(createPayload())
        }
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { aspectRatio: "16:9" } } }),
    )
    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { aspectRatio: "21:9" } } }),
    )
    await zhipuCogVideoXProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { aspectRatio: "16:9", size: "720x480" } } }),
    )

    expect(createBodies[0]?.size).toBe("1920x1080")
    // 未知比例回落默认竖版
    expect(createBodies[1]?.size).toBe("1080x1920")
    // 显式 size 不被比例覆盖
    expect(createBodies[2]?.size).toBe("720x480")
  })

  it("ZHIPU_BASE_URL 覆盖端点（与 llm-provider / cogview 同一约定）", async () => {
    process.env.ZHIPU_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input))
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )

    await zhipuCogVideoXProvider.generate(makeInput())

    expect(calls[0]).toBe("https://open.bigmodel.cn/api/coding/paas/v4/videos/generations")
    expect(calls[1]).toBe(`https://open.bigmodel.cn/api/coding/paas/v4/async-result/${TASK_ID}`)
  })

  it("缺少 ZHIPU_API_KEY → PROVIDER_CREDENTIALS_MISSING 503（未发任何网络请求）", async () => {
    delete process.env.ZHIPU_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() => zhipuCogVideoXProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(error.httpStatus).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("创建任务 HTTP 401 → PROVIDER_UPSTREAM_FAILED 502（含响应摘要）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { code: "1002", message: "鉴权失败" } }, 401)),
    )

    const error = (await errorOf(() => zhipuCogVideoXProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
    expect(error.message).toContain("401")
  })

  it("轮询 task_status=FAIL → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPollCall(String(input)))
          return jsonResponse(pollPayload({ task_status: "FAIL" }))
        return jsonResponse(createPayload())
      }),
    )

    const error = (await errorOf(() => zhipuCogVideoXProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
    expect(error.message).toContain("FAIL")
  })

  it("轮询超时（480s 恒 PROCESSING）→ PROVIDER_UPSTREAM_FAILED 502（fake timers 驱动）", async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPollCall(String(input))) return jsonResponse(pollPayload({ task_status: "PROCESSING" }))
        return jsonResponse(createPayload())
      }),
    )

    const pending = zhipuCogVideoXProvider.generate(makeInput()).then(
      () => null,
      (error: unknown) => error,
    )
    await vi.advanceTimersByTimeAsync(COGVIDEOX_POLL_TIMEOUT_MS + COGVIDEOX_POLL_INTERVAL_MS * 2)
    const error = (await pending) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
    expect(error.message).toContain("超时")
  })

  it("轮询间多次 PROCESSING 后 SUCCESS → 继续下载（轮询推进回归）", async () => {
    vi.useFakeTimers()
    let pollCount = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPollCall(String(input))) {
          pollCount += 1
          return jsonResponse(pollPayload(pollCount < 2 ? { task_status: "PROCESSING" } : {}))
        }
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return videoDownload()
      }),
    )

    const pending = zhipuCogVideoXProvider.generate(makeInput())
    await vi.advanceTimersByTimeAsync(COGVIDEOX_POLL_INTERVAL_MS * 3)
    const output = await pending

    expect(pollCount).toBe(2)
    expect(output.fileExtension).toBe("mp4")
  })

  it("下载失败 HTTP 500 → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPollCall(String(input))) return jsonResponse(pollPayload())
        if (isCreateCall(String(input))) return jsonResponse(createPayload())
        return new Response("storage unavailable", { status: 500 })
      }),
    )

    const error = (await errorOf(() => zhipuCogVideoXProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
  })

  it("SUCCESS 但 video_result 为空 → PROVIDER_UPSTREAM_FAILED 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPollCall(String(input)))
          return jsonResponse(pollPayload({ video_result: [] }))
        return jsonResponse(createPayload())
      }),
    )

    const error = (await errorOf(() => zhipuCogVideoXProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
  })

  it("不支持 jobType=image → PROVIDER_UNSUPPORTED_JOB_TYPE 400（不发网络请求）", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() =>
      zhipuCogVideoXProvider.generate(makeInput({ jobType: "image" })),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(error.httpStatus).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
