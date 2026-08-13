/**
 * artifact integrity 单元测试（PR-4A）
 *
 * 覆盖：
 * 1. computeSha256 —— 基于最终字节流计算 SHA-256
 * 2. validateMagicBytes —— PNG/JPEG/PDF/WebP/GIF magic bytes + 文本类型校验
 * 3. inferPreviewKind —— 根据 mediaType 推断预览类型
 */
import { describe, it, expect } from "vitest"
import {
  computeSha256,
  validateMagicBytes,
  inferPreviewKind,
} from "../artifacts/integrity"

// ─── 1. computeSha256 ────────────────────────────────────────────────

describe("computeSha256()", () => {
  it("空 Buffer 返回有效 SHA-256", () => {
    const hash = computeSha256(Buffer.alloc(0))
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
    // 空字符串的 SHA-256 = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    expect(hash).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
  })

  it("hello world 的 SHA-256 正确", () => {
    const hash = computeSha256(Buffer.from("hello world"))
    expect(hash).toBe("b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9")
  })

  it("hash 基于 字节流 而非 metadata", () => {
    const bytes1 = Buffer.from("content")
    const bytes2 = Buffer.from("content")
    expect(computeSha256(bytes1)).toBe(computeSha256(bytes2))

    // 不同内容产生不同 hash
    const bytes3 = Buffer.from("different content")
    expect(computeSha256(bytes1)).not.toBe(computeSha256(bytes3))
  })

  it("hash 为 64 字符 hex 小写", () => {
    const hash = computeSha256(Buffer.from("test"))
    expect(hash).toMatch(/^[a-f0-9]{64}$/)
  })
})

// ─── 2. validateMagicBytes ───────────────────────────────────────────

describe("validateMagicBytes()", () => {
  it("PNG magic bytes 通过", () => {
    // PNG 前 4 字节: 89 50 4E 47
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const result = validateMagicBytes(pngBytes, "image/png")
    expect(result.valid).toBe(true)
  })

  it("JPEG magic bytes 通过", () => {
    // JPEG 前 3 字节: FF D8 FF
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const result = validateMagicBytes(jpegBytes, "image/jpeg")
    expect(result.valid).toBe(true)
  })

  it("PDF magic bytes 通过", () => {
    // PDF 前 4 字节: 25 50 44 46 (%PDF)
    const pdfBytes = Buffer.from("%PDF-1.4\n...")
    const result = validateMagicBytes(pdfBytes, "application/pdf")
    expect(result.valid).toBe(true)
  })

  it("WebP magic bytes 通过", () => {
    // WebP 前 4 字节: 52 49 46 46 (RIFF)
    const webpBytes = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
    const result = validateMagicBytes(webpBytes, "image/webp")
    expect(result.valid).toBe(true)
  })

  it("GIF87a magic bytes 通过", () => {
    const gifBytes = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61])
    const result = validateMagicBytes(gifBytes, "image/gif")
    expect(result.valid).toBe(true)
  })

  it("GIF89a magic bytes 通过", () => {
    const gifBytes = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    const result = validateMagicBytes(gifBytes, "image/gif")
    expect(result.valid).toBe(true)
  })

  it("声明 PNG 但字节流是 JPEG → 校验失败", () => {
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
    const result = validateMagicBytes(jpegBytes, "image/png")
    expect(result.valid).toBe(false)
    expect(result.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")
  })

  it("声明 PDF 但字节流是 PNG → 校验失败", () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const result = validateMagicBytes(pngBytes, "application/pdf")
    expect(result.valid).toBe(false)
    expect(result.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")
  })

  it("空文件 → 校验失败", () => {
    const result = validateMagicBytes(Buffer.alloc(0), "image/png")
    expect(result.valid).toBe(false)
    expect(result.failureReasonCode).toBe("MIME_VALIDATION_FAILED")
  })

  it("CSV 文本通过校验", () => {
    const csvBytes = Buffer.from("name,age\nAlice,30\nBob,25")
    const result = validateMagicBytes(csvBytes, "text/csv")
    expect(result.valid).toBe(true)
  })

  it("声明 text/csv 但字节流含 NULL 字节 → 校验失败", () => {
    const binaryBytes = Buffer.from([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x00, 0x00])
    const result = validateMagicBytes(binaryBytes, "text/csv")
    expect(result.valid).toBe(false)
    expect(result.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")
  })

  it("HTML 以 <!DOCTYPE html> 开头 → 通过", () => {
    const htmlBytes = Buffer.from("<!DOCTYPE html>\n<html><body>Hello</body></html>")
    const result = validateMagicBytes(htmlBytes, "text/html")
    expect(result.valid).toBe(true)
  })

  it("HTML 以 <html 开头 → 通过", () => {
    const htmlBytes = Buffer.from("<html><body>Hello</body></html>")
    const result = validateMagicBytes(htmlBytes, "text/html")
    expect(result.valid).toBe(true)
  })

  it("声明 text/html 但内容不是 HTML → 校验失败", () => {
    const notHtmlBytes = Buffer.from("This is plain text, not HTML")
    const result = validateMagicBytes(notHtmlBytes, "text/html")
    expect(result.valid).toBe(false)
    expect(result.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")
  })

  it("JSON 文本通过校验", () => {
    const jsonBytes = Buffer.from('{"key":"value"}')
    const result = validateMagicBytes(jsonBytes, "application/json")
    expect(result.valid).toBe(true)
  })

  it("未知 MIME 类型允许通过（previewKind=none）", () => {
    const bytes = Buffer.from("some content")
    const result = validateMagicBytes(bytes, "application/octet-stream")
    expect(result.valid).toBe(true)
  })
})

// ─── 3. inferPreviewKind ─────────────────────────────────────────────

describe("inferPreviewKind()", () => {
  it("image/png → image", () => {
    expect(inferPreviewKind("image/png")).toBe("image")
  })

  it("image/jpeg → image", () => {
    expect(inferPreviewKind("image/jpeg")).toBe("image")
  })

  it("application/pdf → pdf", () => {
    expect(inferPreviewKind("application/pdf")).toBe("pdf")
  })

  it("text/html → html_sandbox", () => {
    expect(inferPreviewKind("text/html")).toBe("html_sandbox")
  })

  it("text/csv → table", () => {
    expect(inferPreviewKind("text/csv")).toBe("table")
  })

  it("application/octet-stream → none", () => {
    expect(inferPreviewKind("application/octet-stream")).toBe("none")
  })

  it("application/vnd.openxmlformats-officedocument.presentationml.presentation → none（PPTX 无预览）", () => {
    expect(inferPreviewKind("application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe("none")
  })
})
