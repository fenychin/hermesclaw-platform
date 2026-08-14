/**
 * 多模态派生解析器（KB-4）
 *
 * 为图像与视频资产生成可审计派生物与定位器。本阶段不调用外部 OCR/ASR 服务，
 * 使用可替换的本地解析接口（stub）：输入为结构化 JSON（图像 regions / 视频 segments），
 * 解析为 MultimodalDerivative。外部服务调用留待 KB-5 经 OpenClaw 执行。
 *
 * 安全：OCR 文本、字幕、视觉描述均视为不可信内容，命中注入标记时标记风险。
 */
import type { MultimodalDerivative, KnowledgeDerivative } from "./types"

/** 本地多模态解析器版本（可替换 stub，保留版本留痕）。 */
export const MULTIMODAL_PARSER_VERSION = "local-stub-v1"

/** 注入标记（与 store 扫描规则一致）。 */
const INJECTION_MARKERS = [
  "ignore previous instructions",
  "忽略之前的指令",
  "忽略以上指令",
  "system prompt",
  "你的新系统提示",
  "你现在是",
  "do not follow",
  "不要遵循",
]

/** 检测文本是否命中注入标记。 */
function detectInjection(text: string): string[] {
  const lower = text.toLowerCase()
  const flags: string[] = []
  for (const m of INJECTION_MARKERS) {
    if (lower.includes(m.toLowerCase())) {
      flags.push(`injection:${m}`)
    }
  }
  return flags
}

interface ImageInput {
  imageId?: string
  width?: number
  height?: number
  regions?: Array<{
    region?: [number, number, number, number]
    ocrText?: string
    description?: string
  }>
}

interface VideoInput {
  durationMs?: number
  segments?: Array<{
    startMs?: number
    endMs?: number
    text?: string
  }>
  keyframes?: Array<{
    timestampMs?: number
    description?: string
  }>
}

function isImageKind(kind: string): boolean {
  return kind === "image"
}

/**
 * 解析多模态资产内容为结构化派生物 + 可检索文本形式。
 * 输入 content 为 JSON 字符串（图像 regions / 视频 segments）。
 */
export function parseMultimodalAsset(
  content: string,
  kind: string,
  assetVersionId: string,
  tenantId: string,
  sourceDigest: string,
): { derivatives: MultimodalDerivative[]; searchable: KnowledgeDerivative[] } {
  const derivatives: MultimodalDerivative[] = []
  const searchable: KnowledgeDerivative[] = []

  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(content) as Record<string, unknown>
  } catch {
    json = {}
  }

  if (isImageKind(kind)) {
    const img = json as unknown as ImageInput
    const imageId = typeof img.imageId === "string" ? img.imageId : "image-default"
    const width = typeof img.width === "number" ? img.width : null
    const height = typeof img.height === "number" ? img.height : null
    const regions = Array.isArray(img.regions) ? img.regions : []

    regions.forEach((r, i) => {
      const region = Array.isArray(r.region) && r.region.length === 4
        ? (r.region as [number, number, number, number])
        : null

      // OCR 文本块（绑定 region）。
      if (typeof r.ocrText === "string" && r.ocrText.length > 0) {
        const riskFlags = detectInjection(r.ocrText)
        const d: MultimodalDerivative = {
          derivativeId: `${assetVersionId}-ocr-${i + 1}`,
          assetVersionId,
          tenantId,
          kind: "image_ocr",
          imageId,
          width,
          height,
          region,
          text: r.ocrText,
          durationMs: null,
          startMs: null,
          endMs: null,
          timestampMs: null,
          generatorVersion: MULTIMODAL_PARSER_VERSION,
          riskFlags,
          sourceDigest,
        }
        derivatives.push(d)
        searchable.push({
          derivativeId: d.derivativeId,
          assetVersionId,
          tenantId,
          kind: "image_ocr",
          index: i + 1,
          text: r.ocrText,
          aclVersion: "1.0.0",
          principals: [],
          sensitivity: "internal",
          sourceDigest,
          locator: region ? { type: "image_region", region } : { type: "image_region", region: [0, 0, 0, 0] },
        })
      }

      // 视觉描述（绑定生成器版本与风险标记）。
      if (typeof r.description === "string" && r.description.length > 0) {
        const riskFlags = detectInjection(r.description)
        const d: MultimodalDerivative = {
          derivativeId: `${assetVersionId}-desc-${i + 1}`,
          assetVersionId,
          tenantId,
          kind: "visual_description",
          imageId,
          width,
          height,
          region,
          text: r.description,
          durationMs: null,
          startMs: null,
          endMs: null,
          timestampMs: null,
          generatorVersion: MULTIMODAL_PARSER_VERSION,
          riskFlags,
          sourceDigest,
        }
        derivatives.push(d)
        searchable.push({
          derivativeId: d.derivativeId,
          assetVersionId,
          tenantId,
          kind: "visual_description",
          index: i + 1,
          text: r.description,
          aclVersion: "1.0.0",
          principals: [],
          sensitivity: "internal",
          sourceDigest,
          locator: region ? { type: "image_region", region } : { type: "image_region", region: [0, 0, 0, 0] },
        })
      }
    })
  } else {
    // 视频资产。
    const vid = json as unknown as VideoInput
    const durationMs = typeof vid.durationMs === "number" ? vid.durationMs : null
    const segments = Array.isArray(vid.segments) ? vid.segments : []
    const keyframes = Array.isArray(vid.keyframes) ? vid.keyframes : []

    segments.forEach((s, i) => {
      const startMs = typeof s.startMs === "number" ? s.startMs : null
      const endMs = typeof s.endMs === "number" ? s.endMs : null
      const text = typeof s.text === "string" ? s.text : ""
      const riskFlags = detectInjection(text)
      const d: MultimodalDerivative = {
        derivativeId: `${assetVersionId}-seg-${i + 1}`,
        assetVersionId,
        tenantId,
        kind: "video_timecode_segment",
        imageId: null,
        width: null,
        height: null,
        region: null,
        text,
        durationMs,
        startMs,
        endMs,
        timestampMs: null,
        generatorVersion: MULTIMODAL_PARSER_VERSION,
        riskFlags,
        sourceDigest,
      }
      derivatives.push(d)
      searchable.push({
        derivativeId: d.derivativeId,
        assetVersionId,
        tenantId,
        kind: "video_timecode_segment",
        index: i + 1,
        text,
        aclVersion: "1.0.0",
        principals: [],
        sensitivity: "internal",
        sourceDigest,
        locator: startMs !== null && endMs !== null
          ? { type: "video_timecode", startMs, endMs }
          : { type: "video_timecode", startMs: 0, endMs: 0 },
      })
    })

    keyframes.forEach((k, i) => {
      const timestampMs = typeof k.timestampMs === "number" ? k.timestampMs : null
      const description = typeof k.description === "string" ? k.description : ""
      const riskFlags = detectInjection(description)
      const d: MultimodalDerivative = {
        derivativeId: `${assetVersionId}-keyframe-${i + 1}`,
        assetVersionId,
        tenantId,
        kind: "video_keyframe",
        imageId: null,
        width: null,
        height: null,
        region: null,
        text: description,
        durationMs,
        startMs: null,
        endMs: null,
        timestampMs,
        generatorVersion: MULTIMODAL_PARSER_VERSION,
        riskFlags,
        sourceDigest,
      }
      derivatives.push(d)
      searchable.push({
        derivativeId: d.derivativeId,
        assetVersionId,
        tenantId,
        kind: "video_keyframe",
        index: i + 1,
        text: description,
        aclVersion: "1.0.0",
        principals: [],
        sensitivity: "internal",
        sourceDigest,
        locator: timestampMs !== null
          ? { type: "video_timecode", startMs: timestampMs, endMs: timestampMs }
          : { type: "video_timecode", startMs: 0, endMs: 0 },
      })
    })
  }

  return { derivatives, searchable }
}
