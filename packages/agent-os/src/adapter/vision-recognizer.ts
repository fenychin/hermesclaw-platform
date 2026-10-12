/**
 * Vision OCR Adapter — 图像识别子服务客户端
 *
 * 三域原则第二域（OpenClaw Execution Runtime）：
 * - 仅做本地 OCR sidecar 的 HTTP 客户端封装与基础错误归一化
 * - 不做策略决策、不做 LLM 推理（属于 Hermes / Industry Pack 职责）
 * - 失败时按 classifyVisionError 归一化错误，调用方决定降级路径
 *
 * Sidecar：apps/vision-ocr-service（RapidOCR，ONNX Runtime CPU 本地推理，
 * 完全离线，数据不出服务器）。端点契约：
 * - GET  /health   → { status, engineReady }
 * - POST /recognize → { ok, data?: { text, blocks, elapsedMs }, error? }
 *
 * 环境变量：
 * - VISION_OCR_URL   sidecar 地址（如 http://127.0.0.1:8101），未配置视为功能关闭
 * - VISION_OCR_TOKEN 可选 Bearer Token
 */

const DEFAULT_TIMEOUT_MS = 30_000

// ─── 类型 ───────────────────────────────────────────────────────────────

export interface VisionOcrBlock {
  text: string
  score: number
  box: number[][]
}

export interface VisionRecognizeResult {
  /** 识别出的全文（按阅读顺序换行拼接） */
  text: string
  /** 分块明细（含坐标与置信度） */
  blocks: VisionOcrBlock[]
  /** 引擎推理耗时 ms */
  elapsedMs: number
  /** 缩放后实际推理的图片尺寸 [w, h] */
  imageSize: [number, number]
  /** 固定 "rapidocr-local"，供调用方区分识别来源 */
  mode: "rapidocr-local"
}

export interface VisionErrorInfo {
  /** 归一化后的错误分类 */
  kind:
    | "disabled"      // VISION_OCR_URL 未配置（功能关闭）
    | "unavailable"   // sidecar 不可达 / 超时
    | "bad-request"   // 图片数据非法（400）
    | "too-large"     // 超过体积上限（413）
    | "auth"          // Token 校验失败（401）
    | "unsupported"   // 图片格式不支持（415）
    | "engine-error"  // 引擎未就绪或推理失败
    | "unknown"
  message: string
}

// ─── 错误归一化 ─────────────────────────────────────────────────────────

export function classifyVisionError(httpStatus: number, body?: string): VisionErrorInfo {
  if (httpStatus === 400) {
    return { kind: "bad-request", message: "图片数据非法（无法解码）" }
  }
  if (httpStatus === 401) {
    return { kind: "auth", message: "OCR 服务鉴权失败（VISION_OCR_TOKEN 不匹配）" }
  }
  if (httpStatus === 413) {
    return { kind: "too-large", message: "图片超过 OCR 服务体积上限" }
  }
  if (httpStatus === 415) {
    return { kind: "unsupported", message: "OCR 服务不支持的图片格式" }
  }
  if (httpStatus >= 500) {
    return { kind: "engine-error", message: `OCR 引擎故障 (${httpStatus})${body ? `: ${body.slice(0, 120)}` : ""}` }
  }
  return { kind: "unknown", message: `OCR 请求失败 (${httpStatus})` }
}

// ─── 可用性探测 ─────────────────────────────────────────────────────────

/** 是否配置了 OCR sidecar 地址（调用方在调用前应自行判断，避免无意义请求） */
export function isOcrAvailable(): boolean {
  return Boolean(process.env.VISION_OCR_URL?.trim())
}

/** 探测 sidecar 健康状态（引擎是否就绪）。不可达时返回 null 而非抛错。 */
export async function probeOcrHealth(timeoutMs = 3_000): Promise<{ ready: boolean } | null> {
  const baseUrl = process.env.VISION_OCR_URL?.trim()
  if (!baseUrl) return null
  try {
    const res = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { ready: false }
    const data = (await res.json()) as { engineReady?: boolean }
    return { ready: Boolean(data.engineReady) }
  } catch {
    return null
  }
}

// ─── 主调用函数 ─────────────────────────────────────────────────────────

/**
 * 调用本地 OCR sidecar 识别图片文字。
 *
 * @param imageBase64 纯 base64（不含 data: 前缀）
 * @param options.timeoutMs 默认 30s（CPU 推理大图可能较慢）
 * @throws Error 附带 classified 字段（VisionErrorInfo），调用方据此降级
 */
export async function recognizeImage(
  imageBase64: string,
  options?: { timeoutMs?: number },
): Promise<VisionRecognizeResult> {
  const baseUrl = process.env.VISION_OCR_URL?.trim()
  if (!baseUrl) {
    throw Object.assign(new Error("VISION_OCR_URL 未配置，图像识别功能关闭"), {
      classified: { kind: "disabled", message: "图像识别功能未启用" } satisfies VisionErrorInfo,
    })
  }

  const token = process.env.VISION_OCR_TOKEN?.trim()
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  try {
    const res = await fetch(`${baseUrl}/recognize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ image_base64: imageBase64 }),
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (!res.ok) {
      const errBody = await res.text().catch(() => "")
      const classified = classifyVisionError(res.status, errBody)
      throw Object.assign(new Error(classified.message), { upstreamStatus: res.status, classified })
    }

    const data = (await res.json()) as {
      ok: boolean
      data?: {
        text: string
        blocks: VisionOcrBlock[]
        elapsed_ms: number
        image_size: number[]
        mode: string
      }
      error?: string
    }

    if (!data.ok || !data.data) {
      throw Object.assign(new Error(data.error ?? "OCR 识别失败"), {
        classified: { kind: "engine-error", message: data.error ?? "OCR 识别失败" } satisfies VisionErrorInfo,
      })
    }

    return {
      text: data.data.text,
      blocks: data.data.blocks ?? [],
      elapsedMs: data.data.elapsed_ms ?? 0,
      imageSize: [data.data.image_size?.[0] ?? 0, data.data.image_size?.[1] ?? 0],
      mode: "rapidocr-local",
    }
  } catch (err) {
    // 已分类错误直接上抛
    if (err instanceof Error && (err as { classified?: unknown }).classified) {
      throw err
    }
    if (err instanceof Error && err.name === "TimeoutError") {
      throw Object.assign(new Error(`OCR 请求超时 (>${timeoutMs}ms)`), {
        classified: { kind: "unavailable", message: "OCR 服务响应超时" } satisfies VisionErrorInfo,
      })
    }
    throw Object.assign(
      new Error(`OCR 服务不可达: ${err instanceof Error ? err.message : String(err)}`),
      { classified: { kind: "unavailable", message: "OCR 服务不可达" } satisfies VisionErrorInfo },
    )
  }
}
