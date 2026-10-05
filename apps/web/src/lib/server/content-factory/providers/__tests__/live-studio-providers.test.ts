// @vitest-environment node
/**
 * [LIVE] Studio 双 Provider 真实 API 验证（付费调用，门控跳过）
 *
 * 运行条件（缺一则整 describe 跳过，零网络请求）：
 *   - 图生图：OPENAI_API_KEY（GPT Image 2.5 Flare，约 $0.11/次）
 *   - 图生视频：BYTEPLUS_ARK_API_KEY（Seedance 2.5 Edit，约 $0.35/次）
 *
 * 验证面：真实凭据 → 真实上游 → 参考图（产品图）驱动的 i2i/i2v 全链路：
 *   请求被上游接受（非 4xx）→ 返回真实图像字节（PNG 魔数）/ 视频（MP4 ftyp）。
 * 端点覆盖走 OPENAI_BASE_URL / BYTEPLUS_ARK_BASE_URL（代理/网关部署同约定）。
 *
 * 运行：OPENAI_API_KEY=sk-... pnpm exec vitest run src/lib/server/content-factory/providers/__tests__/live-studio-providers.test.ts
 */
import { describe, expect, it } from "vitest"

import { byteplusSeedanceProvider } from "../byteplus-seedance-provider"
import { openaiImagesProvider } from "../openai-images-provider"
import type { GenerationProviderInput } from "../../generation-provider"

/** 最小合法 PNG（1x1 红色像素，i一句复刻指令 + 该参考图足以驱动 i2i/i2v 请求接受性验证） */
const RED_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
const PRODUCT_REF = {
  assetId: "asset-live-product",
  kind: "product",
  dataUrl: `data:image/png;base64,${RED_PIXEL_PNG_BASE64}`,
}

function makeInput(jobType: "image" | "video"): GenerationProviderInput {
  return {
    jobId: `job-live-${jobType}`,
    workspaceId: "ws-live-test",
    jobType,
    prompt:
      "以参考图中的产品为唯一主体，生成一张明亮棚拍产品特写海报，保持产品外观100%一致",
    negativePrompt: "模糊",
    inputSnapshot: {
      providerOptions:
        jobType === "image"
          ? { model: "gpt-image-2-5-flare", aspectRatio: "1:1", resolution: "1K" }
          : { model: "seedance-2-5-edit", aspectRatio: "9:16", durationSec: 5 },
    },
    idempotencyKey: `idem-live-${jobType}-${Date.now()}`,
    referenceImages: [PRODUCT_REF],
  }
}

const HAS_OPENAI = Boolean(process.env.OPENAI_API_KEY?.trim())
const HAS_ARK = Boolean(process.env.BYTEPLUS_ARK_API_KEY?.trim())

describe.skipIf(!HAS_OPENAI)("[LIVE] GPT Image 2.5 Flare 图生图（OPENAI_API_KEY 门控）", () => {
  it(
    "真实 /images/edits：参考图驱动 i2i → 返回 PNG 字节（魔数校验）",
    { timeout: 300_000 },
    async () => {
      const output = await openaiImagesProvider.generate(makeInput("image"))
      expect(output.buffer.byteLength).toBeGreaterThan(1000)
      expect(output.contentType).toBe("image/png")
      expect(output.fileExtension).toBe("png")
      // PNG 魔数
      expect(output.buffer.subarray(0, 4).toString("latin1")).toBe("\x89PNG")
    },
  )
})

describe.skipIf(!HAS_ARK)("[LIVE] Seedance 2.5 Edit 图生视频（BYTEPLUS_ARK_API_KEY 门控）", () => {
  it(
    "真实 ModelArk 三跳：创建 → 轮询 succeeded → 下载 MP4（ftyp 校验）",
    { timeout: 600_000 },
    async () => {
      const output = await byteplusSeedanceProvider.generate(makeInput("video"))
      expect(output.buffer.byteLength).toBeGreaterThan(10_000)
      expect(output.contentType).toBe("video/mp4")
      expect(output.fileExtension).toBe("mp4")
      // MP4 ftyp 魔数（offset 4）
      expect(output.buffer.subarray(4, 8).toString("latin1")).toBe("ftyp")
    },
  )
})
