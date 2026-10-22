// @vitest-environment node
/**
 * 智谱 CogView-4 图像供应商单测（P9-1 单测先行）
 *
 * stub 全局 fetch 驱动真实 generate 路径，覆盖：
 * - 契约：name/supportedJobTypes/defaultModels（image/cover → cogview-4）
 * - estimateCost：官方公开价 0.06 元/张，与输入无关（常数）
 * - 成功双跳：POST 创建任务拿 data[0].url → 二次 GET 下载字节 → image/png Buffer
 * - size 透传（inputSnapshot.size，缺省 1024x1024）；请求带 30s 超时 abort signal
 * - ZHIPU_BASE_URL 覆盖（与 llm-provider 的 ZHIPU_CHAT_URL 同一约定）
 * - 凭据缺失 / 上游 4xx / 响应缺 URL / 图片下载失败 → 统一错误码语义
 *   （PROVIDER_CREDENTIALS_MISSING 503 / PROVIDER_UPSTREAM_FAILED 502）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  ZHIPU_COGVIEW_PROVIDER_ID,
  zhipuCogViewProvider,
} from "../zhipu-cogview-provider"
import type { GenerationProviderInput } from "../../generation-provider"

const IMAGE_URL = "https://cdn.example.com/cogview-out.png"
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-test-1",
    workspaceId: "ws-test-1",
    jobType: "image",
    prompt: "一只戴贝雷帽的橘猫，扁平插画",
    negativePrompt: "模糊",
    inputSnapshot: {},
    idempotencyKey: "idem-test-1",
    ...overrides,
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function imageDownload(): Response {
  return new Response(IMAGE_BYTES, { status: 200, headers: { "content-type": "image/png" } })
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("zhipu-cogview provider（P9-1）", () => {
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

  it("契约：id/jobTypes/defaultModels 符合 P9-1 方案（image/cover → cogview-4）", () => {
    expect(zhipuCogViewProvider.name).toBe(ZHIPU_COGVIEW_PROVIDER_ID)
    expect(zhipuCogViewProvider.name).toBe("zhipu-cogview-4")
    expect(zhipuCogViewProvider.providerVersion).toBe("2")
    expect(zhipuCogViewProvider.supportedJobTypes).toEqual(["image", "cover"])
    expect(zhipuCogViewProvider.defaultModels).toEqual({ image: "cogview-4", cover: "cogview-4" })
  })

  it("estimateCost：官方价 0.06 元/张，与 prompt/jobType 无关（常数计价）", () => {
    expect(zhipuCogViewProvider.estimateCost(makeInput())).toBe(0.06)
    expect(zhipuCogViewProvider.estimateCost(makeInput({ prompt: "很长".repeat(500) }))).toBe(0.06)
    expect(zhipuCogViewProvider.estimateCost(makeInput({ jobType: "cover" }))).toBe(0.06)
  })

  it("generate 成功：POST 创建任务 → 二次 GET 下载 → 输出 PNG Buffer（含 30s 超时 signal）", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return String(input).includes("/images/generations")
          ? jsonResponse({ created: 1726000000, data: [{ url: IMAGE_URL }] })
          : imageDownload()
      }),
    )

    const output = await zhipuCogViewProvider.generate(makeInput())

    expect(calls).toHaveLength(2)
    const createCall = calls[0] as { url: string; init?: RequestInit }
    expect(createCall.url).toBe("https://open.bigmodel.cn/api/paas/v4/images/generations")
    expect(createCall.init?.method).toBe("POST")
    expect((createCall.init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-zhipu-key",
    )
    expect(createCall.init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.parse(String(createCall.init?.body))).toEqual({
      model: "cogview-4",
      prompt: "一只戴贝雷帽的橘猫，扁平插画",
      size: "1024x1024",
      watermark: false,
    })
    expect(calls[1]?.url).toBe(IMAGE_URL)

    expect(output.buffer.equals(Buffer.from(IMAGE_BYTES))).toBe(true)
    expect(output.contentType).toBe("image/png")
    expect(output.fileExtension).toBe("png")
  })

  it("Content-Type 头谎报 png 实为 JPEG 字节 → 以魔数嗅探为准输出 jpg/image/jpeg（真实 CDN 行为回归）", async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/images/generations")
          ? jsonResponse({ data: [{ url: IMAGE_URL }] })
          : new Response(jpegBytes, { status: 200, headers: { "content-type": "image/png" } }),
      ),
    )

    const output = await zhipuCogViewProvider.generate(makeInput())

    expect(output.fileExtension).toBe("jpg")
    expect(output.contentType).toBe("image/jpeg")
  })

  it("generate 透传 inputSnapshot.size（缺省 1024x1024）", async () => {
    const bodies: unknown[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/images/generations")) {
          bodies.push(JSON.parse(String(init?.body)))
          return jsonResponse({ data: [{ url: IMAGE_URL }] })
        }
        return imageDownload()
      }),
    )

    await zhipuCogViewProvider.generate(makeInput({ inputSnapshot: { size: "1344x768" } }))
    await zhipuCogViewProvider.generate(makeInput())

    expect(bodies[0]).toMatchObject({ size: "1344x768" })
    expect(bodies[1]).toMatchObject({ size: "1024x1024" })
  })

  it("图生图：referenceImages 首张作 image_url + prompt 前置参考语义行；无参考图请求体与 prompt 原样", async () => {
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/images/generations")) {
          bodies.push(JSON.parse(String(init?.body)))
          return jsonResponse({ data: [{ url: IMAGE_URL }] })
        }
        return imageDownload()
      }),
    )
    const dataUrl = "data:image/png;base64,aGVsbG8="

    await zhipuCogViewProvider.generate(
      makeInput({
        referenceImages: [{ assetId: "asset-cover", kind: "template_cover", dataUrl }],
      }),
    )
    expect(bodies[0]?.image_url).toBe(dataUrl)
    expect(String(bodies[0]?.prompt)).toContain("参考图模式")
    expect(String(bodies[0]?.prompt)).toContain("一只戴贝雷帽的橘猫")

    await zhipuCogViewProvider.generate(makeInput())
    expect("image_url" in (bodies[1] ?? {})).toBe(false)
    expect(bodies[1]?.prompt).toBe("一只戴贝雷帽的橘猫，扁平插画")
  })

  it("模型透传：providerOptions.model cogview* 生效，未知前缀回落 cogview-4", async () => {
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/images/generations")) {
          bodies.push(JSON.parse(String(init?.body)))
          return jsonResponse({ data: [{ url: IMAGE_URL }] })
        }
        return imageDownload()
      }),
    )

    await zhipuCogViewProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { model: "cogview-4-plus" } } }),
    )
    await zhipuCogViewProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { model: "gpt-image-2-5" } } }),
    )

    expect(bodies[0]?.model).toBe("cogview-4-plus")
    expect(bodies[1]?.model).toBe("cogview-4")
  })

  it("比例映射：providerOptions.aspectRatio 映射官方分辨率（snapshot.size 与显式档优先）", async () => {
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/images/generations")) {
          bodies.push(JSON.parse(String(init?.body)))
          return jsonResponse({ data: [{ url: IMAGE_URL }] })
        }
        return imageDownload()
      }),
    )

    await zhipuCogViewProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { aspectRatio: "9:16" } } }),
    )
    await zhipuCogViewProvider.generate(
      makeInput({ inputSnapshot: { size: "1440x720", providerOptions: { aspectRatio: "9:16" } } }),
    )
    await zhipuCogViewProvider.generate(
      makeInput({ inputSnapshot: { providerOptions: { aspectRatio: "21:9" } } }),
    )

    expect(bodies[0]?.size).toBe("768x1344")
    // 显式 snapshot.size 不被比例覆盖
    expect(bodies[1]?.size).toBe("1440x720")
    // 未知比例回落默认
    expect(bodies[2]?.size).toBe("1024x1024")
  })

  it("ZHIPU_BASE_URL 覆盖生效（与 llm-provider 同一约定）", async () => {
    process.env.ZHIPU_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input))
        return String(input).includes("/images/generations")
          ? jsonResponse({ data: [{ url: IMAGE_URL }] })
          : imageDownload()
      }),
    )

    await zhipuCogViewProvider.generate(makeInput())

    expect(calls[0]).toContain("https://open.bigmodel.cn/api/coding/paas/v4/images/generations")
  })

  it("缺少 ZHIPU_API_KEY → PROVIDER_CREDENTIALS_MISSING 503（未发任何网络请求）", async () => {
    delete process.env.ZHIPU_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = await errorOf(() => zhipuCogViewProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(appError.httpStatus).toBe(503)
    expect(appError.message).toContain("ZHIPU_API_KEY")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("上游 HTTP 401 → PROVIDER_UPSTREAM_FAILED 502（中文文案含状态码与响应摘要）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "invalid api key" }, 401)),
    )

    const error = await errorOf(() => zhipuCogViewProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.httpStatus).toBe(502)
    expect(appError.message).toContain("401")
    expect(appError.message).toContain("invalid api key")
  })

  it("上游 200 但 data[0].url 缺失 → PROVIDER_UPSTREAM_FAILED", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ data: [] })))

    const error = await errorOf(() => zhipuCogViewProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.message).toContain("URL")
  })

  it("图片下载失败（非 2xx）→ PROVIDER_UPSTREAM_FAILED", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/images/generations")
          ? jsonResponse({ data: [{ url: IMAGE_URL }] })
          : new Response("not found", { status: 404 }),
      ),
    )

    const error = await errorOf(() => zhipuCogViewProvider.generate(makeInput()))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(appError.message).toContain("下载")
  })

  it("不支持的 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE（未发请求）", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = await errorOf(() => zhipuCogViewProvider.generate(makeInput({ jobType: "voice" })))

    expect(error).toBeInstanceOf(AppException)
    const appError = error as AppException
    expect(appError.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(appError.httpStatus).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
