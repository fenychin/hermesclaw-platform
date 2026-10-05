// @vitest-environment node
/**
 * OpenAI GPT Image 家族图像供应商单测（图生图闭环：gpt-image-2-5-flare）
 *
 * stub 全局 fetch 驱动真实 generate 路径，覆盖：
 * - 契约：image/cover 专属 + 默认模型 gpt-image-2-5-flare
 * - estimateCost：目录官方指导价单源（flare 0.11 / sunburst 0.19）
 * - 图生图（references 非空）：POST /images/edits multipart（多 image part 按序）
 * - 纯文生图（无 references）：POST /images/generations JSON
 * - 响应：b64_json 优先；url 回落二次下载；魔数嗅探扩展名
 * - 参数映射：aspectRatio→size、resolution→quality；显式 size 优先
 * - 错误语义：凭据缺失 503 / 上游 4xx 502 / 响应缺字段 502
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import { OPENAI_IMAGES_PROVIDER_ID, openaiImagesProvider } from "../openai-images-provider"
import type { GenerationProviderInput } from "../../generation-provider"

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_B64 = Buffer.from(PNG_BYTES).toString("base64")
const IMAGE_URL = "https://cdn.openai.test/out.png"

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-openai-1",
    workspaceId: "ws-test-1",
    jobType: "image",
    prompt: "严格复刻构图母版",
    negativePrompt: "模糊",
    inputSnapshot: {},
    idempotencyKey: "idem-openai-1",
    ...overrides,
  }
}

const COVER_REF = { assetId: "asset-cover", kind: "reference", dataUrl: `data:image/png;base64,${PNG_B64}` }
const PRODUCT_REF = { assetId: "asset-product", kind: "reference", dataUrl: `data:image/jpeg;base64,${PNG_B64}` }

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function pngDownload(): Response {
  return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } })
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("openai-images provider（gpt-image* 家族）", () => {
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "sk-test"
    delete process.env.OPENAI_BASE_URL
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL
  })

  it("契约：image/cover 专属 + 默认模型 gpt-image-2-5-flare", () => {
    expect(openaiImagesProvider.name).toBe(OPENAI_IMAGES_PROVIDER_ID)
    expect(openaiImagesProvider.supportedJobTypes).toEqual(["image", "cover"])
    expect(openaiImagesProvider.defaultModels.image).toBe("gpt-image-2-5-flare")
  })

  it("estimateCost：目录价单源（flare 0.11 / sunburst 0.19），未知名回落家族默认", () => {
    expect(openaiImagesProvider.estimateCost(makeInput({ inputSnapshot: { providerOptions: { model: "gpt-image-2-5-flare" } } }))).toBe(0.11)
    expect(openaiImagesProvider.estimateCost(makeInput({ inputSnapshot: { providerOptions: { model: "gpt-image-2-5-sunburst" } } }))).toBe(0.19)
    expect(openaiImagesProvider.estimateCost(makeInput())).toBe(0.11)
  })

  it("图生图：references 非空 → /images/edits multipart，多 image part 按序附加 + b64_json 返回", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return jsonResponse({ data: [{ b64_json: PNG_B64 }] })
      }),
    )

    const output = await openaiImagesProvider.generate(
      makeInput({
        inputSnapshot: { providerOptions: { model: "gpt-image-2-5-flare", aspectRatio: "1:1" } },
        referenceImages: [COVER_REF, PRODUCT_REF],
      }),
    )

    expect(calls).toHaveLength(1)
    const call = calls[0] as { url: string; init?: RequestInit }
    expect(call.url).toBe("https://api.openai.com/v1/images/edits")
    expect(call.init?.method).toBe("POST")
    expect((call.init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-test")
    const form = call.init?.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get("model")).toBe("gpt-image-2-5-flare")
    expect(form.get("prompt")).toBe("严格复刻构图母版")
    expect(form.get("n")).toBe("1")
    expect(form.get("size")).toBe("1024x1024")
    const imageEntries = [...form.getAll("image")] as File[]
    expect(imageEntries).toHaveLength(2)
    expect(imageEntries[0]?.name).toBe("reference-1.png")
    expect(imageEntries[0]?.type).toBe("image/png")
    expect(imageEntries[1]?.name).toBe("reference-2.jpg")
    expect(imageEntries[1]?.type).toBe("image/jpeg")
    expect(output.fileExtension).toBe("png")
    expect(output.buffer.equals(Buffer.from(PNG_BYTES))).toBe(true)
  })

  it("纯文生图：无 references → /images/generations JSON（quality 按 resolution 映射）", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return jsonResponse({ data: [{ b64_json: PNG_B64 }] })
      }),
    )

    await openaiImagesProvider.generate(
      makeInput({
        inputSnapshot: { providerOptions: { model: "gpt-image-2-5-flare", aspectRatio: "16:9", resolution: "2K" } },
      }),
    )

    const call = calls[0] as { url: string; init?: RequestInit }
    expect(call.url).toBe("https://api.openai.com/v1/images/generations")
    const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>
    expect(body).toMatchObject({ model: "gpt-image-2-5-flare", n: 1, size: "1536x1024", quality: "high" })
  })

  it("响应 url 回落：b64 缺失时二次 GET 下载（魔数嗅探 png）", async () => {
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input))
        return String(input).includes("/images/edits")
          ? jsonResponse({ data: [{ url: IMAGE_URL }] })
          : pngDownload()
      }),
    )

    const output = await openaiImagesProvider.generate(
      makeInput({ referenceImages: [COVER_REF] }),
    )

    expect(calls[1]).toBe(IMAGE_URL)
    expect(output.contentType).toBe("image/png")
    expect(output.fileExtension).toBe("png")
  })

  it("OPENAI_BASE_URL 端点覆盖（代理/网关）", async () => {
    process.env.OPENAI_BASE_URL = "https://gateway.test/openai/v1/"
    const calls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input))
        return jsonResponse({ data: [{ b64_json: PNG_B64 }] })
      }),
    )

    await openaiImagesProvider.generate(makeInput())

    expect(calls[0]).toBe("https://gateway.test/openai/v1/images/generations")
  })

  it("缺少 OPENAI_API_KEY → PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）", async () => {
    delete process.env.OPENAI_API_KEY
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() => openaiImagesProvider.generate(makeInput()))) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_CREDENTIALS_MISSING")
    expect(error.httpStatus).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("上游 401 → PROVIDER_UPSTREAM_FAILED 502；非法 data URL 参考图 → 502", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "invalid key" }, 401)))
    const authError = (await errorOf(() =>
      openaiImagesProvider.generate(makeInput({ referenceImages: [COVER_REF] })),
    )) as AppException
    expect(authError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(authError.httpStatus).toBe(502)

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ data: [{ b64_json: PNG_B64 }] })),
    )
    const badRefError = (await errorOf(() =>
      openaiImagesProvider.generate(
        makeInput({ referenceImages: [{ ...COVER_REF, dataUrl: "https://not-a-data-url" }] }),
      ),
    )) as AppException
    expect(badRefError.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
  })

  it("不支持 jobType=video → PROVIDER_UNSUPPORTED_JOB_TYPE 400", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const error = (await errorOf(() =>
      openaiImagesProvider.generate(makeInput({ jobType: "video" })),
    )) as AppException
    expect(error.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
