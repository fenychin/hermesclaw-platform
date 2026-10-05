import { AppException } from "@/lib/server/exceptions"

import { readReferenceImages } from "../generation-provider"
import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * 智谱 CogView-4 图像供应商（P9-1：image / cover 真实化）
 *
 * 官方端点：POST {ZHIPU_BASE_URL}/images/generations → data[0].url → 二次 GET 下载字节。
 * 下载 Content-Type 以字节魔数嗅探为准（真实验证发现 CDN 头可能谎报 png 实为 jpg），响应头兜底。
 * - 凭据：ZHIPU_API_KEY（与 llm-provider 复用同一变量，.env 单源）
 * - 端点覆盖：ZHIPU_BASE_URL（与 llm-provider 的 ZHIPU_CHAT_URL 同一约定）
 * - 计价：官方公开价 0.06 元/张（cogview-4 无水印）；estimateCost 为常数
 * - 尺寸：inputSnapshot.size 透传（如 1344x768），缺省 1024x1024；
 *   size 缺省时按 providerOptions.aspectRatio 映射官方支持分辨率（复刻比例选择生效）
 * - 图生图（复刻模板闭环）：referenceImages 非空时请求体附 image_url（首张主参考，
 *   data URL），并前置参考语义 prompt 行（保持构图/替换主体/人物形象）。上游支持
 *   该参数即生效图生图；不支持时该字段被忽略，prompt 语义行仍收窄产出，不劣化文生图。
 * - 模型：providerOptions.model 以 cogview 前缀开头时透传（目录内显式选择），
 *   其余回落 cogview-4
 * - 错误语义：凭据缺失 PROVIDER_CREDENTIALS_MISSING 503（不发网络请求）；
 *   上游失败 PROVIDER_UPSTREAM_FAILED 502（消息含状态码与响应摘要）
 */

export const ZHIPU_COGVIEW_PROVIDER_ID = "zhipu-cogview-4"

const COGVIEW_DEFAULT_MODEL = "cogview-4"
const COGVIEW_DEFAULT_SIZE = "1024x1024"
/** aspectRatio → 官方支持分辨率（CogView-4 支持档：1024x1024/768x1344/864x1152/1344x768/1152x864/1440x720/720x1440） */
const COGVIEW_ASPECT_SIZE: Record<string, string> = {
  "9:16": "768x1344",
  "16:9": "1344x768",
  "1:1": "1024x1024",
  "3:4": "864x1152",
  "4:3": "1152x864",
}
const COGVIEW_PRICE_PER_IMAGE = 0.06
const COGVIEW_TIMEOUT_MS = 30_000
const COGVIEW_DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
const RESPONSE_EXCERPT_MAX = 500

const IMAGE_EXTENSION_BY_CONTENT_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
}

const CONTENT_TYPE_BY_IMAGE_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
}

/** 字节魔数嗅探真实图像格式（CDN Content-Type 头不可信，字节为准） */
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

function readSnapshotString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

async function responseExcerpt(response: Response): Promise<string> {
  const text = await response.text().catch(() => "")
  return text.slice(0, RESPONSE_EXCERPT_MAX)
}

function requireCredentials(): string {
  const apiKey = process.env.ZHIPU_API_KEY?.trim()
  if (!apiKey) {
    throw new AppException(
      "PROVIDER_CREDENTIALS_MISSING",
      "智谱 CogView 凭据缺失：请配置 ZHIPU_API_KEY（与 llm-provider 共用同一变量）",
      503,
    )
  }
  return apiKey
}

function upstreamFailure(message: string): AppException {
  return new AppException("PROVIDER_UPSTREAM_FAILED", message, 502)
}

/** 参考图语义 prompt 行（无参考图不注入，幂等） */
const REFERENCE_PROMPT_LINE =
    "参考图模式：保持首张参考图的构图与镜头语言，主体替换为提示词描述的产品/人物，其余参考图提供产品外观与人物形象。"

function buildReferenceAwarePrompt(prompt: string, referenceCount: number): string {
  return referenceCount > 0 ? `${REFERENCE_PROMPT_LINE}\n${prompt}` : prompt
}

export const zhipuCogViewProvider: GenerationProvider = {
  name: ZHIPU_COGVIEW_PROVIDER_ID,
  providerVersion: "2",
  supportedJobTypes: ["image", "cover"],
  defaultModels: { image: COGVIEW_DEFAULT_MODEL, cover: COGVIEW_DEFAULT_MODEL },

  estimateCost(_input: GenerationProviderInput): number {
    return COGVIEW_PRICE_PER_IMAGE
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!zhipuCogViewProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${ZHIPU_COGVIEW_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const apiKey = requireCredentials()

    const baseUrl = process.env.ZHIPU_BASE_URL?.trim() || COGVIEW_DEFAULT_BASE_URL
    const options =
      input.inputSnapshot.providerOptions &&
      typeof input.inputSnapshot.providerOptions === "object"
        ? (input.inputSnapshot.providerOptions as Record<string, unknown>)
        : {}
    const aspectRatio = readSnapshotString(options.aspectRatio)
    const size =
      readSnapshotString(input.inputSnapshot.size) ??
      (aspectRatio ? COGVIEW_ASPECT_SIZE[aspectRatio] : undefined) ??
      COGVIEW_DEFAULT_SIZE
    const references = readReferenceImages(input)
    const modelOption = readSnapshotString(options.model)
    const model = modelOption && modelOption.startsWith("cogview") ? modelOption : COGVIEW_DEFAULT_MODEL

    const createResponse = await fetch(`${baseUrl}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: buildReferenceAwarePrompt(input.prompt, references.length),
        size,
        watermark: false,
        // 图生图：首张主参考（data URL）；上游不支持时该字段被忽略，回落实力文生图
        ...(references[0] ? { image_url: references[0].dataUrl } : {}),
      }),
      signal: AbortSignal.timeout(COGVIEW_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `智谱 CogView 请求失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!createResponse.ok) {
      throw upstreamFailure(
        `智谱 CogView 请求失败：HTTP ${createResponse.status}，响应：${await responseExcerpt(createResponse)}`,
      )
    }
    const payload = (await createResponse.json().catch(() => null)) as {
      data?: { url?: unknown }[] | null
    } | null
    const imageUrl = readSnapshotString(payload?.data?.[0]?.url)
    if (!imageUrl) {
      throw upstreamFailure(
        `智谱 CogView 响应缺少 data[0].URL：${JSON.stringify(payload)?.slice(0, RESPONSE_EXCERPT_MAX) ?? ""}`,
      )
    }

    const imageResponse = await fetch(imageUrl, {
      signal: AbortSignal.timeout(COGVIEW_TIMEOUT_MS),
    }).catch((error: unknown) => {
      throw upstreamFailure(
        `智谱 CogView 图像下载失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
    if (!imageResponse.ok) {
      throw upstreamFailure(`智谱 CogView 图像下载失败：HTTP ${imageResponse.status}`)
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer())
    const headerContentType = imageResponse.headers.get("content-type")?.split(";")[0]?.trim() || ""
    const fileExtension =
      sniffImageFormat(buffer) ?? IMAGE_EXTENSION_BY_CONTENT_TYPE[headerContentType] ?? "png"
    return {
      buffer,
      contentType: CONTENT_TYPE_BY_IMAGE_EXTENSION[fileExtension] ?? "image/png",
      fileExtension,
    }
  },
}
