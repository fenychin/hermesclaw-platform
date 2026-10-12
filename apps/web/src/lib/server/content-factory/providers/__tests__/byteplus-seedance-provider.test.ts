// @vitest-environment node
/**
 * 字节 Seedance 家族视频供应商单测（图生视频闭环：seedance-2-5-edit）
 *
 * stub 全局 fetch 驱动真实三跳链路，覆盖：
 * - 契约：video 专属 + 默认模型 seedance-2-5-edit
 * - estimateCost：目录官方指导价单源（seedance-2-5-edit 0.35）
 * - 创建任务：content 数组 = text + 按序 image_url 参考图；ratio/duration 透传
 *   （durationSec 兼容 + 3-12s 钳制）；watermark=false
 * - 轮询：running→succeeded→下载 mp4（ftyp 魔数）；failed → 502；超时 → 502
 * - 凭据缺失 503；不支持 jobType 400
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  BYTEPLUS_SEEDANCE_PROVIDER_ID,
  SEEDANCE_POLL_INTERVAL_MS,
  SEEDANCE_POLL_TIMEOUT_MS,
  byteplusSeedanceProvider,
} from "../byteplus-seedance-provider"
import type { GenerationProviderInput } from "../../generation-provider"

const TASK_ID = "task-seedance-1"
const VIDEO_URL = "https://ark-cdn.test/seedance-out.mp4"
/** 最小合法 MP4 头：box size 24 + "ftyp" + "mp42" */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
])

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-seedance-1",
    workspaceId: "ws-test-1",
    jobType: "video",
    prompt: "严格复刻构图母版的运镜与节奏",
    negativePrompt: "模糊",
    inputSnapshot: {},
    idempotencyKey: "idem-seedance-1",
    ...overrides,
  }
}

const COVER_REF = { assetId: "asset-cover", kind: "reference", dataUrl: "data:image/png;base64,aGVsbG8=" }
const PRODUCT_REF = { assetId: "asset-product", kind: "reference", dataUrl: "data:image/jpeg;base64,Zm9v" }

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function videoDownload(): Response {
  return new Response(MP4_BYTES, { status: 200, headers: { "content-type": "video/mp4" } })
}

function isCreate(url: string): boolean {
  return url.includes("/contents/generations/tasks") && !url.includes(`/${TASK_ID}`)
}

function isPoll(url: string): boolean {
  return url.endsWith(`/contents/generations/tasks/${TASK_ID}`)
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("byteplus-seedance provider（seedance* 家族）", () => {
  beforeEach(() => {
    process.env.BYTEPLUS_ARK_API_KEY = "ark-test"
    delete process.env.BYTEPLUS_ARK_BASE_URL
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
    delete process.env.BYTEPLUS_ARK_API_KEY
    delete process.env.BYTEPLUS_ARK_BASE_URL
  })

  it("契约：video 专属 + 默认模型 seedance-2-5-edit + 轮询窗口 < 600s 编排超时", () => {
    expect(byteplusSeedanceProvider.name).toBe(BYTEPLUS_SEEDANCE_PROVIDER_ID)
    expect(byteplusSeedanceProvider.supportedJobTypes).toEqual(["video"])
    expect(byteplusSeedanceProvider.defaultModels.video).toBe("seedance-2-5-edit")
    expect(SEEDANCE_POLL_TIMEOUT_MS).toBeLessThan(600_000)
    expect(SEEDANCE_POLL_INTERVAL_MS).toBeGreaterThan(0)
  })

  it("estimateCost：目录价单源（seedance-2-5-edit 0.35），未知名回落家族默认", () => {
    expect(byteplusSeedanceProvider.estimateCost(makeInput({ inputSnapshot: { providerOptions: { model: "seedance-2-5-edit" } } }))).toBe(0.35)
    expect(byteplusSeedanceProvider.estimateCost(makeInput({ inputSnapshot: { providerOptions: { model: "seedance-2-5" } } }))).toBe(0.6)
    expect(byteplusSeedanceProvider.estimateCost(makeInput())).toBe(0.35)
  })

  it("三跳成功：创建（参考图按序 image_url）→ 轮询 succeeded → 下载 mp4（ftyp 魔数）", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        if (isPoll(String(input))) return jsonResponse({ id: TASK_ID, status: "succeeded", content: { video_url: VIDEO_URL } })
        if (isCreate(String(input))) return jsonResponse({ id: TASK_ID, status: "queued" })
        return videoDownload()
      }),
    )

    const output = await byteplusSeedanceProvider.generate(
      makeInput({
        inputSnapshot: {
          providerOptions: { model: "seedance-2-5-edit", aspectRatio: "9:16", durationSec: 8 },
        },
        referenceImages: [COVER_REF, PRODUCT_REF],
      }),
    )

    expect(calls).toHaveLength(3)
    const createCall = calls[0] as { url: string; init?: RequestInit }
    expect(createCall.url).toBe("https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks")
    expect((createCall.init?.headers as Record<string, string>).Authorization).toBe("Bearer ark-test")
    const body = JSON.parse(String(createCall.init?.body)) as {
      model: string
      duration: number
      ratio: string
      watermark: boolean
      content: Array<{ type: string; text?: string; image_url?: { url: string } }>
    }
    expect(body.model).toBe("seedance-2-5-edit")
    expect(body.duration).toBe(8)
    expect(body.ratio).toBe("9:16")
    expect(body.watermark).toBe(false)
    expect(body.content[0]?.type).toBe("text")
    expect(body.content[0]?.text).toContain("严格复刻")
    expect(body.content[1]?.image_url?.url).toBe(COVER_REF.dataUrl)
    expect(body.content[2]?.image_url?.url).toBe(PRODUCT_REF.dataUrl)

    const pollCall = calls[1] as { url: string }
    expect(pollCall.url).toBe(`https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/${TASK_ID}`)

    expect(calls[2]?.url).toBe(VIDEO_URL)
    expect(output.buffer.equals(Buffer.from(MP4_BYTES))).toBe(true)
    expect(output.contentType).toBe("video/mp4")
  })

  it("duration 钳制 3-12s；缺省 5；ratio 缺省 9:16", async () => {
    const createBodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isCreate(String(input))) {
          createBodies.push(JSON.parse(String(init?.body)))
          return jsonResponse({ id: TASK_ID })
        }
        if (isPoll(String(input))) return jsonResponse({ id: TASK_ID, status: "succeeded", content: { video_url: VIDEO_URL } })
        return videoDownload()
      }),
    )

    await byteplusSeedanceProvider.generate(makeInput({ inputSnapshot: { providerOptions: { durationSec: 30 } } }))
    await byteplusSeedanceProvider.generate(makeInput({ inputSnapshot: { providerOptions: { duration: 1 } } }))
    await byteplusSeedanceProvider.generate(makeInput())

    expect(createBodies[0]?.duration).toBe(12)
    expect(createBodies[1]?.duration).toBe(3)
    expect(createBodies[2]?.duration).toBe(5)
    expect(createBodies[2]?.ratio).toBe("9:16")
  })

  it("轮询 running→succeeded 推进（fake timers）；status=failed → 502 含原因", async () => {
    vi.useFakeTimers()
    let pollCount = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPoll(String(input))) {
          pollCount += 1
          return pollCount < 2
            ? jsonResponse({ id: TASK_ID, status: "running" })
            : jsonResponse({ id: TASK_ID, status: "succeeded", content: { video_url: VIDEO_URL } })
        }
        if (isCreate(String(input))) return jsonResponse({ id: TASK_ID, status: "queued" })
        return videoDownload()
      }),
    )

    const pending = byteplusSeedanceProvider.generate(makeInput())
    await vi.advanceTimersByTimeAsync(SEEDANCE_POLL_INTERVAL_MS * 3)
    const output = await pending
    expect(pollCount).toBe(2)
    expect(output.fileExtension).toBe("mp4")

    vi.useRealTimers()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPoll(String(input))) return jsonResponse({ id: TASK_ID, status: "failed", error: { message: "内容审核未通过" } })
        return jsonResponse({ id: TASK_ID })
      }),
    )
    const failed = (await errorOf(() => byteplusSeedanceProvider.generate(makeInput()))) as AppException
    expect(failed.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(failed.message).toContain("内容审核未通过")
  })

  it("轮询超时（480s 恒 running）→ 502（fake timers 驱动）", async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (isPoll(String(input))) return jsonResponse({ id: TASK_ID, status: "running" })
        return jsonResponse({ id: TASK_ID, status: "queued" })
      }),
    )

    const pending = byteplusSeedanceProvider.generate(makeInput()).then(
      () => null,
      (error: unknown) => error,
    )
    await vi.advanceTimersByTimeAsync(SEEDANCE_POLL_TIMEOUT_MS + SEEDANCE_POLL_INTERVAL_MS * 2)
    const error = (await pending) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.message).toContain("超时")
  })

  it("创建 401 → 502；缺凭据 → 503 不发请求；不支持 jobType → 400", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: { message: "unauthorized" } }, 401)))
    const authError = (await errorOf(() => byteplusSeedanceProvider.generate(makeInput()))) as AppException
    expect(authError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(authError.httpStatus).toBe(502)

    delete process.env.BYTEPLUS_ARK_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const credError = (await errorOf(() => byteplusSeedanceProvider.generate(makeInput()))) as AppException
    expect(credError.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(credError.httpStatus).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()

    vi.stubGlobal("fetch", fetchMock)
    const jobTypeError = (await errorOf(() =>
      byteplusSeedanceProvider.generate(makeInput({ jobType: "image" })),
    )) as AppException
    expect(jobTypeError.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
  })
})
