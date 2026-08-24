/**
 * Artifact Integrity — SHA-256 计算与 magic-byte 校验
 *
 * 两个核心职责：
 * 1. computeSha256(bytes) —— 基于最终字节流计算 SHA-256（不是 metadata 或文件名）
 * 2. validateMagicBytes(bytes, expectedMediaType) —— MIME 与 magic bytes 一致性校验
 *
 * 安全约束：
 * - hash 计算基于生成后的最终字节流
 * - mediaType 与扩展名、magic bytes 必须进行服务端一致性校验
 * - 不匹配时立即隔离（quarantine），禁止预览和下载
 */
import { createHash } from "node:crypto"

/**
 * 计算字节流的 SHA-256 完整性摘要。
 * 返回 64 字符 hex 字符串。
 */
export function computeSha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** Magic bytes 签名定义 */
interface MagicByteSignature {
  /** MIME 类型 */
  mediaType: string
  /** 文件扩展名（不含点） */
  extension: string
  /** magic bytes 前缀（十六进制字符串） */
  magicBytes: string[]
  /** 预览类型 */
  previewKind: "image" | "pdf" | "html_sandbox" | "table" | "none"
}

/** 常见文件类型的 magic bytes 映射 */
const MAGIC_BYTE_SIGNATURES: MagicByteSignature[] = [
  // 图片
  {
    mediaType: "image/png",
    extension: "png",
    magicBytes: ["89504e47"],
    previewKind: "image",
  },
  {
    mediaType: "image/jpeg",
    extension: "jpeg",
    magicBytes: ["ffd8ffe0", "ffd8ffe1", "ffd8ffe2", "ffd8ffe3"],
    previewKind: "image",
  },
  {
    mediaType: "image/webp",
    extension: "webp",
    magicBytes: ["52494646"],
    previewKind: "image",
  },
  {
    mediaType: "image/gif",
    extension: "gif",
    magicBytes: ["474946383761", "474946383961"],
    previewKind: "image",
  },
  // 文档
  {
    mediaType: "application/pdf",
    extension: "pdf",
    magicBytes: ["25504446"],
    previewKind: "pdf",
  },
]

/** 文本类型检测（无固定 magic bytes，通过内容特征判断） */
const TEXT_MEDIA_TYPES = new Set([
  "text/csv",
  "text/html",
  "text/plain",
  "application/json",
  "text/markdown",
])

/** Magic byte 校验结果 */
export interface MagicByteValidationResult {
  /** 是否通过校验 */
  valid: boolean
  /** 检测到的实际 MIME 类型（基于 magic bytes） */
  detectedMediaType?: string
  /** 受控失败原因码 */
  failureReasonCode?: "MAGIC_BYTES_MISMATCH" | "MIME_VALIDATION_FAILED"
  /** 人类可读的受控描述 */
  failureMessage?: string
}

/**
 * 校验字节流的 magic bytes 与声明的 mediaType 是否一致。
 *
 * 对于二进制格式（PNG/JPEG/PDF 等），检查 magic bytes 前缀。
 * 对于文本格式（CSV/HTML/JSON 等），检查是否为有效文本（无 binary 字符）。
 */
export function validateMagicBytes(
  bytes: Buffer,
  expectedMediaType: string,
): MagicByteValidationResult {
  if (bytes.length === 0) {
    return {
      valid: false,
      failureReasonCode: "MIME_VALIDATION_FAILED",
      failureMessage: "File is empty",
    }
  }

  // 文本类型：检查是否为有效 UTF-8 文本
  if (TEXT_MEDIA_TYPES.has(expectedMediaType)) {
    // 检查前 1024 字节是否有 NULL 字节（二进制特征）
    const checkLength = Math.min(bytes.length, 1024)
    for (let i = 0; i < checkLength; i++) {
      if (bytes[i] === 0x00) {
        return {
          valid: false,
          failureReasonCode: "MAGIC_BYTES_MISMATCH",
          failureMessage: `Expected text media type ${expectedMediaType} but file contains NULL bytes (binary content)`,
        }
      }
    }
    // HTML 特殊检测：检查是否以 <!DOCTYPE html> 或 <html 开头（不区分大小写）
    if (expectedMediaType === "text/html") {
      const head = bytes.slice(0, Math.min(bytes.length, 200)).toString("utf-8").trim().toLowerCase()
      if (!head.startsWith("<!doctype html") && !head.startsWith("<html")) {
        return {
          valid: false,
          failureReasonCode: "MAGIC_BYTES_MISMATCH",
          failureMessage: "Expected HTML but content does not start with <!DOCTYPE html> or <html>",
        }
      }
    }
    return { valid: true, detectedMediaType: expectedMediaType }
  }

  // 二进制类型：匹配 magic bytes
  const signature = MAGIC_BYTE_SIGNATURES.find((s) => s.mediaType === expectedMediaType)
  if (!signature) {
    // 未知 MIME 类型，允许通过（但 previewKind 为 none）
    return { valid: true, detectedMediaType: expectedMediaType }
  }

  // 检查 magic bytes 前缀
  const fileHexPrefix = bytes.slice(0, 16).toString("hex").toLowerCase()
  const matchedMagic = signature.magicBytes.find((mb) =>
    fileHexPrefix.startsWith(mb.toLowerCase()),
  )

  if (!matchedMagic) {
    return {
      valid: false,
      failureReasonCode: "MAGIC_BYTES_MISMATCH",
      failureMessage: `Expected ${expectedMediaType} but magic bytes do not match. Got prefix: ${fileHexPrefix.slice(0, 16)}`,
    }
  }

  return { valid: true, detectedMediaType: expectedMediaType }
}

/**
 * 根据 mediaType 推断预览类型。
 */
export function inferPreviewKind(mediaType: string): "none" | "image" | "pdf" | "html_sandbox" | "table" {
  if (mediaType.startsWith("image/")) return "image"
  if (mediaType === "application/pdf") return "pdf"
  if (mediaType === "text/html") return "html_sandbox"
  if (mediaType === "text/csv") return "table"
  return "none"
}
