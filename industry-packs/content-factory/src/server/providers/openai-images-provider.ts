import { AppException } from "../shared/exceptions"
import { findStudioImageModel } from "../shared/studio-models"

import { readReferenceImages } from "../generation-provider"
import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * OpenAI GPT Image 家族图像供应商（图生图闭环：gpt-image-2-5-sunburst/flare/gpt-image-2）
 *
 * 双端点：
 * - 图生图（referenceImages 非空）：POST {OPENAI_BASE_URL}/images/edits
 *   multipart —— model/prompt/n/size/quality + 多个 image 文件 part
 *   （模板封面/产品图/头像按序附加，多参考图驱动主体替换）。
 * - 纯文生图（无参考图）：POST {OPENAI_BASE_URL}/images/generations JSON。
 * 响应 data[0].b64_json（优先，gpt-image 缺省返回 b64）或 data[0].url（二次 GET 下载）。
 *
 * - 凭据：OPENAI_API_KEY（与 llm-provider 的 openai 分支同一变量）
 * - 端点覆盖：OPENAI_BASE_URL（缺省 https://api.openai.com/v1，代理/网关可换）
 * - 计价：lib/studio-models 目录官方指导价单源（flare 0.11 / sunburst 0.19 / gpt-image-2 0.05）
 * - 参数：providerOptions.model 须 gpt-image 前缀（缺省 gpt-image-2-5-flare）；
 *   size 由 providerOptions.size 或 aspectRatio 映射（1:1→1024x1024；16:9/4:3→1536x1024；
 *   9:16/3:4→1024x1536）；quality 由 resolution 映射（1K→medium；2K/4K→high）
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；
 *   上游失败 PROVIDER_UPSTREAM_FAILED 502（含状态码与响应摘要）
 */

export const OPENAI_IMAGES_PROVIDER_ID = "openai-images"

const OPENAI_FAMILY_DEFAULT_MODEL = "gpt-image-2-5-flare"
const OPENAI_FAMILY_DEFAULT_PRICE_USD = 0.11
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1"
const OPENAI_REQUEST_TIMEOUT_MS = 120_000
const OPENAI_DOWNLOAD_TIMEOUT_MS = 60_000
const RESPONSE_EXCERPT_MAX = 500

const ASPECT_TO_SIZE: Record<string, string> = {
  "1:1": "1024x1024",
  "16:9": "1536x1024",
  "4:3": "1536x1024",
  "9:16": "1024x1536",
  "3:4": "1024x1536",
}

const RESOLUTION_TO_QUALITY: Record<string, string> = {
  "1K": "medium",
  "2K": "high",
  "4K": "high",
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
}

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function requireCredentials(): string {
  const apiKey = process.env.OPENAI_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "OpenAI GPT Image 凭据缺失：请配置 OPENAI_API_KEY（与 llm-provider 的 openai 分支共用同一变量）",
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

/** data URL → {mime, buffer}（非法格式抛上游失败，防脏数据静默） */
function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:([^;]+);base64,([\s\S]*)$/.exec(dataUrl)
  if (!match) {
    throw upstreamFailure(`OpenAI GPT Image 参考图 data URL 格式非法（前缀：${dataUrl.slice(0, 32)}…）`)
  }
  return { mime: match[1], buffer: Buffer.from(match[2], "base64") }
}

/** 字节魔数嗅探（CDN/网关 Content-Type 不可信，与 cogview 同一防御） */
function sniffImageFormat(buffer: Buffer): string | null {
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "png"
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg"
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "webp"
  }
  return null
}

export const openaiImagesProvider: GenerationProvider = {
  name: OPENAI_IMAGES_PROVIDER_ID,
  providerVersion: "1",
  supportedJobTypes: ["image", "cover"],
  defaultModels: { image: OPENAI_FAMILY_DEFAULT_MODEL, cover: OPENAI_FAMILY_DEFAULT_MODEL },

  estimateCost(input: GenerationProviderInput): number {
    const options = input.inputSnapshot.providerOptions
    const model =
      options && typeof options === "object"
        ? readString((options as Record<string, unknown>).model)
        : null
    if (model && model.startsWith("gpt-image")) {
      return findStudioImageModel(model)?.officialPriceUsd ?? OPENAI_FAMILY_DEFAULT_PRICE_USD
    }
    return OPENAI_FAMILY_DEFAULT_PRICE_USD
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!openaiImagesProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${OPENAI_IMAGES_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, "")
    const options =
      input.inputSnapshot.providerOptions && typeof input.inputSnapshot.providerOptions === "object"
        ? (input.inputSnapshot.providerOptions as Record<string, unknown>)
        : {}
    const modelOption = readString(options.model)
    const model = modelOption && modelOption.startsWith("gpt-image") ? modelOption : OPENAI_FAMILY_DEFAULT_MODEL
    const aspectRatio = readString(options.aspectRatio)
    const size = readString(options.size) ?? (aspectRatio ? ASPECT_TO_SIZE[aspectRatio] : undefined) ?? "1024x1024"
    const quality = readString(options.resolution)
      ? RESOLUTION_TO_QUALITY[readString(options.resolution) as string]
      : undefined
    const references = readReferenceImages(input)

    let response: Response
    if (references.length > 0) {
      // 图生图：images/edits multipart，参考图按序附加（首张 = 构图母版/主参考）
      const form = new FormData()
      form.append("model", model)
      form.append("prompt", input.prompt)
      form.append("n", "1")
      form.append("size", size)
      if (quality) form.append("quality", quality)
      references.forEach((reference, index) => {
        const { mime, buffer } = parseDataUrl(reference.dataUrl)
        const extension = EXTENSION_BY_MIME[mime] ?? "png"
        form.append(
          "image",
          new Blob([new Uint8Array(buffer)], { type: mime }),
          `reference-${index + 1}.${extension}`,
        )
      })
      response = await fetch(`${baseUrl}/images/edits`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(OPENAI_REQUEST_TIMEOUT_MS),
      }).catch((error: unknown) => {
        throw upstreamFailure(
          `OpenAI GPT Image 请求失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
    } else {
      // 纯文生图：images/generations JSON
      response = await fetch(`${baseUrl}/images/generations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          prompt: input.prompt,
          n: 1,
          size,
          ...(quality ? { quality } : {}),
        }),
        signal: AbortSignal.timeout(OPENAI_REQUEST_TIMEOUT_MS),
      }).catch((error: unknown) => {
        throw upstreamFailure(
          `OpenAI GPT Image 请求失败：${error instanceof Error ? error.message : String(error)}`,
        )
      })
    }

    if (!response.ok) {
      throw upstreamFailure(
        `OpenAI GPT Image 请求失败：HTTP ${response.status}，响应：${await responseExcerpt(response)}`,
      )
    }
    const payload = (await response.json().catch(() => null)) as {
      data?: Array<{ b64_json?: unknown; url?: unknown }>
    } | null
    const entry = payload?.data?.[0]
    const b64Json = readString(entry?.b64_json)
    if (b64Json) {
      const buffer = Buffer.from(b64Json, "base64")
      const extension = sniffImageFormat(buffer) ?? "png"
      return {
        buffer,
        contentType: CONTENT_TYPE_BY_EXTENSION[extension] ?? "image/png",
        fileExtension: extension,
      }
    }
    const imageUrl = readString(entry?.url)
    if (!imageUrl) {
      throw upstreamFailure(
        `OpenAI GPT Image 响应缺少 data[0].b64_json/url：${JSON.stringify(payload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }

    const imageResponse = await fetch(imageUrl, {
      signal: AbortSignal.timeout(OPENAI_DOWNLOAD_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `OpenAI GPT Image 图像下载失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!imageResponse.ok) {
      throw upstreamFailure(`OpenAI GPT Image 图像下载失败：HTTP ${imageResponse.status}`)
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer())
    const headerContentType = imageResponse.headers.get("content-type")?.split(";")[0]?.trim() || ""
    const extension = sniffImageFormat(buffer) ?? EXTENSION_BY_MIME[headerContentType] ?? "png"
    return {
      buffer,
      contentType: CONTENT_TYPE_BY_EXTENSION[extension] ?? "image/png",
      fileExtension: extension,
    }
  },
}
