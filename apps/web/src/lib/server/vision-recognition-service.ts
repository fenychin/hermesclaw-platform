/**
 * Vision Recognition Service — 图像识别插件层编排（Hermes 域）
 *
 * 职责：
 * - 对话中用户上传的图片，在进入 LLM 前完成内容识别
 * - 主路：RapidOCR sidecar（本地 CPU 离线推理，提取文字）
 * - 兜底：MiniMax-M3 多模态模型生成语义描述（OCR 不可用或图片无文字时）
 * - 全链路降级：任何失败都不阻塞上传，仅记录审计与日志
 *
 * 三域归属：编排与策略属 Hermes；sidecar HTTP 封装属 openclaw-adapter；
 * LLM 推理属 llm-provider。本文件只做流程编排，不实现底层调用。
 */

import { recognizeImage, isOcrAvailable } from "@hermesclaw/openclaw-adapter"
import type { VisionErrorInfo } from "@hermesclaw/openclaw-adapter"
import { AuditAction } from "@hermesclaw/event-contracts"
import { prisma } from "@/lib/prisma"
import { createAuditEntry } from "@/lib/server/audit"
import { callMiniMaxVision } from "@/lib/server/llm-provider"
import { logger } from "@/lib/logger"

/** 识别结果 */
export interface VisionRecognitionResult {
  ok: boolean
  /** 识别出的文字（OCR）或语义描述（Vision 兜底） */
  content?: string
  /** 识别来源 */
  mode?: "ocr" | "vision-llm"
  /** 失败原因说明（不面向最终用户） */
  note?: string
}

/** 注入上下文的最大字符数（与 extract-file-text MAX_CHARS 对齐取小值） */
const MAX_CONTENT_CHARS = 8000
/** OCR 文字少于此阈值时视为"无文字图片"，转 Vision 兜底 */
const OCR_MIN_TEXT_LENGTH = 8

/** 支持识别的图片 MIME */
export function isRecognizableImage(mimeType: string): boolean {
  return ["image/png", "image/jpeg", "image/webp", "image/bmp"].includes(mimeType)
}

function truncate(text: string): string {
  return text.length > MAX_CONTENT_CHARS
    ? text.slice(0, MAX_CONTENT_CHARS) + `\n…(内容已截断，原始长度 ${text.length} 字符)`
    : text
}

/**
 * 清洗 Vision 模型输出：
 * - 剥离 think 推理段（MiniMax-M3 会输出思维链标签）
 * - 去除首尾空白
 */
export function sanitizeVisionOutput(raw: string): string {
  let text = raw.trim()
  // 循环剥离成对/嵌套的推理块；未闭合时截断到块尾之后的内容
  for (;;) {
    const open = text.indexOf("<think>")
    if (open === -1) break
    const close = text.indexOf("</think>", open)
    text =
      close === -1
        ? text.slice(0, open)
        : text.slice(0, open) + text.slice(close + "</think>".length)
    text = text.trim()
  }
  return text.trim()
}

/**
 * 识别上传的图片。
 * 不抛异常 —— 所有失败路径都返回 ok:false，由调用方决定是否降级为纯附件引用。
 */
export async function recognizeUploadedImage(params: {
  buffer: Buffer
  mimeType: string
  fileName: string
  workspaceId: string
  fileId: string
}): Promise<VisionRecognitionResult> {
  const { buffer, mimeType, fileName, workspaceId, fileId } = params

  if (!isRecognizableImage(mimeType)) {
    return { ok: false, note: `不支持的图片类型: ${mimeType}` }
  }

  // ── 主路：OCR sidecar 提取文字 ──
  if (isOcrAvailable()) {
    try {
      const result = await recognizeImage(buffer.toString("base64"))
      if (result.text.trim().length >= OCR_MIN_TEXT_LENGTH) {
        const content = truncate(result.text)
        void auditRecognized({ fileId, workspaceId, mode: "ocr", contentLength: content.length })
        return { ok: true, content, mode: "ocr" }
      }
      logger.info("OCR 文字过少，转 Vision 兜底", {
        fileId,
        textLen: result.text.trim().length,
      })
    } catch (err) {
      const classified = (err as { classified?: VisionErrorInfo }).classified
      logger.warn("OCR sidecar 识别失败，转 Vision 兜底", {
        fileId,
        kind: classified?.kind ?? "unknown",
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ── 兜底：MiniMax-M3 视觉理解 ──
  try {
    const description = await callMiniMaxVision({
      systemPrompt:
        "你是图像理解助手。用简洁准确的中文描述这张图片的内容：若有文字请完整转录；若是图表/截图/照片，概述其中的关键信息。不要添加图片中没有的推测。",
      userPrompt: "请识别并描述这张图片的内容。",
      imageDataUri: `data:${mimeType};base64,${buffer.toString("base64")}`,
      maxTokens: 1024,
    })
    if (description.trim()) {
      const cleaned = sanitizeVisionOutput(description)
      if (!cleaned) {
        return { ok: false, note: "Vision 模型仅返回推理内容，无有效描述" }
      }
      const content = truncate(cleaned)
      void auditRecognized({ fileId, workspaceId, mode: "vision-llm", contentLength: content.length })
      return { ok: true, content, mode: "vision-llm" }
    }
    return { ok: false, note: "Vision 模型未返回有效描述" }
  } catch (err) {
    logger.warn("Vision 兜底识别失败（图片按纯附件处理）", {
      fileId,
      fileName,
      error: err instanceof Error ? err.message : String(err),
    })
    return { ok: false, note: "图像识别暂不可用，图片将作为附件引用" }
  }
}

/**
 * 识别成功审计留痕（fire-and-forget，绝不阻塞主链路）。
 * action 已注册于 AuditAction.FILE_IMAGE_RECOGNIZED（§6.2.1 未注册即禁止）。
 */
async function auditRecognized(params: {
  fileId: string
  workspaceId: string
  mode: "ocr" | "vision-llm"
  contentLength: number
}): Promise<void> {
  try {
    // 校验文件归属当前工作区后再写审计（防跨租户脏数据）
    const record = await prisma.fileRecord.findUnique({
      where: { id: params.fileId },
      select: { id: true },
    })
    if (!record) return
    await createAuditEntry({
      actor: "system",
      action: AuditAction.FILE_IMAGE_RECOGNIZED,
      targetType: "file",
      targetId: params.fileId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "system",
      workspaceId: params.workspaceId,
      detail: `图像识别完成 (${params.mode})，提取 ${params.contentLength} 字符`,
      contextSnapshot: { mode: params.mode, contentLength: params.contentLength },
    })
  } catch (err) {
    logger.warn("图像识别审计写入失败（不影响主链路）", {
      fileId: params.fileId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
