/**
 * PR-4C 预览 renderer 契约测试
 *
 * 验证重点：
 * 1. 各格式 renderer 正确渲染（image / csv / html_sandbox / pdf / metadata_only）
 * 2. 格式白名单：Office/ZIP/未知 MIME 降级为 metadata_only
 * 3. 安全策略：magic byte 校验、字节大小限制
 * 4. CSV 限行限列 + HTML 转义
 * 5. HTML sandbox CSP 配置正确
 * 6. 不使用 dangerouslySetInnerHTML（通过 sentinel 扫描确认）
 */
import { describe, it, expect } from "vitest"
import {
  renderPreview,
  renderImagePreview,
  renderCsvPreview,
  renderHtmlSandboxPreview,
  renderPdfPreview,
  renderMetadataOnlyPreview,
  PreviewRenderError,
  PREVIEW_SECURITY_POLICY,
  HTML_SANDBOX_CSP,
  HTML_SANDBOX_IFRAME_ATTRS,
  HTML_SANDBOX_SRCDOC_CSP_META,
  isPreviewable,
  inferPreviewRenderKind,
  isOfficeDocument,
  isDangerousMime,
} from "../index"
import type { PreviewRendererInput } from "../index"

// ─── 测试数据 ─────────────────────────────────────────────────────────

// PNG magic bytes (89504e470d0a1a0a)
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01,
])

// JPEG magic bytes (ffd8ffe0)
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
])

// PDF magic bytes (25504446 = %PDF)
const PDF_BYTES = Buffer.from([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34,
  0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
])

// 构造合法的 PreviewRendererInput
function makeInput(overrides: Partial<PreviewRendererInput>): PreviewRendererInput {
  return {
    bytes: PNG_BYTES,
    mediaType: "image/png",
    previewKind: "image",
    workspaceId: "ws-test",
    artifactId: "art-001",
    grantId: "grant-001",
    ...overrides,
  }
}

// ─── 1. 格式白名单与 MIME 分类 ──────────────────────────────────────

describe("格式白名单与 MIME 分类", () => {
  it("1. 图片 MIME 支持预览", () => {
    expect(isPreviewable("image/png")).toBe(true)
    expect(isPreviewable("image/jpeg")).toBe(true)
    expect(isPreviewable("image/webp")).toBe(true)
    expect(isPreviewable("image/gif")).toBe(true)
  })

  it("2. CSV MIME 支持预览", () => {
    expect(isPreviewable("text/csv")).toBe(true)
    expect(isPreviewable("application/csv")).toBe(true)
  })

  it("3. PDF MIME 支持预览", () => {
    expect(isPreviewable("application/pdf")).toBe(true)
  })

  it("4. HTML MIME 支持 sandbox 预览", () => {
    expect(isPreviewable("text/html")).toBe(true)
  })

  it("5. Office MIME 不支持预览", () => {
    expect(isPreviewable("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(false)
    expect(isPreviewable("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(false)
    expect(isPreviewable("application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe(false)
  })

  it("6. ZIP/可执行 MIME 不支持预览", () => {
    expect(isPreviewable("application/zip")).toBe(false)
    expect(isPreviewable("application/x-msdownload")).toBe(false)
    expect(isPreviewable("application/octet-stream")).toBe(false)
  })

  it("7. inferPreviewRenderKind 正确推导", () => {
    expect(inferPreviewRenderKind("image/png")).toBe("image")
    expect(inferPreviewRenderKind("text/csv")).toBe("table")
    expect(inferPreviewRenderKind("application/pdf")).toBe("pdf")
    expect(inferPreviewRenderKind("text/html")).toBe("html_sandbox")
    expect(inferPreviewRenderKind("application/zip")).toBeNull()
  })

  it("8. isOfficeDocument 正确识别", () => {
    expect(isOfficeDocument("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(true)
    expect(isOfficeDocument("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe(true)
    expect(isOfficeDocument("application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe(true)
    expect(isOfficeDocument("application/pdf")).toBe(false)
  })

  it("9. isDangerousMime 正确识别", () => {
    expect(isDangerousMime("application/zip")).toBe(true)
    expect(isDangerousMime("application/x-msdownload")).toBe(true)
    expect(isDangerousMime("application/x-executable")).toBe(true)
    expect(isDangerousMime("application/pdf")).toBe(false)
  })
})

// ─── 2. Image Renderer ─────────────────────────────────────────────

describe("ImageRenderer", () => {
  it("10. PNG 图片成功渲染", () => {
    const result = renderImagePreview(makeInput({ bytes: PNG_BYTES, mediaType: "image/png" }))
    expect(result.kind).toBe("image")
    expect(result.contentType).toBe("image_bytes")
    expect(result.httpContentType).toBe("image/png")
    expect(result.payload).toBe(PNG_BYTES)
    expect(result.httpHeaders["X-Content-Type-Options"]).toBe("nosniff")
  })

  it("11. JPEG 图片成功渲染", () => {
    const result = renderImagePreview(makeInput({ bytes: JPEG_BYTES, mediaType: "image/jpeg" }))
    expect(result.kind).toBe("image")
    expect(result.httpContentType).toBe("image/jpeg")
  })

  it("12. 图片过大拒绝", () => {
    const largeBytes = Buffer.alloc(PREVIEW_SECURITY_POLICY.image.maxByteSize + 1, 0)
    // 写入 PNG magic bytes
    PNG_BYTES.copy(largeBytes)

    expect(() =>
      renderImagePreview(makeInput({ bytes: largeBytes, mediaType: "image/png" })),
    ).toThrow(PreviewRenderError)
  })

  it("13. magic bytes 不匹配拒绝", () => {
    // 声明为 PNG，但字节是 JPEG
    expect(() =>
      renderImagePreview(makeInput({ bytes: JPEG_BYTES, mediaType: "image/png" })),
    ).toThrow(PreviewRenderError)
  })
})

// ─── 3. CSV Renderer ───────────────────────────────────────────────

describe("CsvRenderer", () => {
  it("14. CSV 成功渲染为 table", () => {
    const csvBytes = Buffer.from("name,age\nAlice,30\nBob,25")
    const result = renderCsvPreview(makeInput({
      bytes: csvBytes,
      mediaType: "text/csv",
      previewKind: "table",
    }))

    expect(result.kind).toBe("table")
    expect(result.contentType).toBe("csv_table_json")
    expect(result.httpContentType).toBe("application/json; charset=utf-8")

    const payload = result.payload as { headers: string[]; rows: string[][] }
    expect(payload.headers).toEqual(["name", "age"])
    expect(payload.rows).toEqual([["Alice", "30"], ["Bob", "25"]])
  })

  it("15. CSV 限行（超过 maxRows 截断）", () => {
    const rows = Array.from({ length: 200 }, (_, i) => `row${i},value${i}`).join("\n")
    const csvBytes = Buffer.from(`header1,header2\n${rows}`)
    const result = renderCsvPreview(makeInput({
      bytes: csvBytes,
      mediaType: "text/csv",
      previewKind: "table",
    }))

    const payload = result.payload as { rows: string[][]; truncated: boolean }
    expect(payload.rows.length).toBe(PREVIEW_SECURITY_POLICY.csv.maxRows)
    expect(payload.truncated).toBe(true)
  })

  it("16. CSV 限列（超过 maxColumns 截断）", () => {
    const headers = Array.from({ length: 30 }, (_, i) => `col${i}`).join(",")
    const csvBytes = Buffer.from(`${headers}\nval1,val2,val3`)
    const result = renderCsvPreview(makeInput({
      bytes: csvBytes,
      mediaType: "text/csv",
      previewKind: "table",
    }))

    const payload = result.payload as { headers: string[] }
    expect(payload.headers.length).toBe(PREVIEW_SECURITY_POLICY.csv.maxColumns)
  })

  it("17. CSV HTML 转义（防止 XSS）", () => {
    const csvBytes = Buffer.from('name,desc\nAlice,"<script>alert(1)</script>"')
    const result = renderCsvPreview(makeInput({
      bytes: csvBytes,
      mediaType: "text/csv",
      previewKind: "table",
    }))

    const payload = result.payload as { rows: string[][] }
    const escapedCell = payload.rows[0][1]
    expect(escapedCell).toContain("&lt;script&gt;")
    expect(escapedCell).not.toContain("<script>")
  })

  it("18. CSV 带引号转义", () => {
    const csvBytes = Buffer.from('name,desc\n"Alice","She said ""hello"""')
    const result = renderCsvPreview(makeInput({
      bytes: csvBytes,
      mediaType: "text/csv",
      previewKind: "table",
    }))

    const payload = result.payload as { rows: string[][] }
    expect(payload.rows[0][1]).toBe("She said &quot;hello&quot;")
  })
})

// ─── 4. HTML Sandbox Renderer ──────────────────────────────────────

describe("HtmlSandboxRenderer", () => {
  it("19. HTML 成功渲染为 sandbox payload（含 CSP meta 注入）", () => {
    const htmlBytes = Buffer.from("<html><body><h1>Hello</h1></body></html>")
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))

    expect(result.kind).toBe("html_sandbox")
    expect(result.contentType).toBe("html_sandbox_payload")
    expect(result.httpContentType).toBe("text/html; charset=utf-8")
    // 安全核查 1：srcDoc 内部必须包含强制 CSP meta
    const payload = result.payload as string
    expect(payload).toContain('http-equiv="Content-Security-Policy"')
    expect(payload).toContain("script-src 'none'")
    expect(payload).toContain("connect-src 'none'")
    // 原始 HTML 内容保留
    expect(payload).toContain("<h1>Hello</h1>")
  })

  it("20. HTML sandbox CSP 禁止 script", () => {
    const htmlBytes = Buffer.from("<html></html>")
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))

    expect(result.httpHeaders["Content-Security-Policy"]).toContain("script-src 'none'")
    expect(result.httpHeaders["Content-Security-Policy"]).toContain("default-src 'none'")
    expect(result.httpHeaders["Content-Security-Policy"]).toContain("connect-src 'none'")
  })

  it("21. HTML sandbox CSP 常量正确", () => {
    expect(HTML_SANDBOX_CSP).toContain("script-src 'none'")
    expect(HTML_SANDBOX_CSP).toContain("connect-src 'none'")
    expect(HTML_SANDBOX_CSP).toContain("frame-ancestors 'self'")
    expect(HTML_SANDBOX_CSP).toContain("navigate-to 'none'")
  })

  it("22. HTML sandbox iframe attrs 不含 allow-scripts", () => {
    expect(HTML_SANDBOX_IFRAME_ATTRS).not.toContain("allow-scripts")
    expect(HTML_SANDBOX_IFRAME_ATTRS).not.toContain("allow-same-origin")
    expect(HTML_SANDBOX_IFRAME_ATTRS).not.toContain("allow-top-navigation")
  })

  it("23. HTML 过大拒绝", () => {
    const largeHtml = Buffer.alloc(PREVIEW_SECURITY_POLICY.htmlSandbox.maxByteSize + 1, 0x61)
    expect(() =>
      renderHtmlSandboxPreview(makeInput({
        bytes: largeHtml,
        mediaType: "text/html",
        previewKind: "html_sandbox",
      })),
    ).toThrow(PreviewRenderError)
  })
})

// ─── 4b. 安全核查 1：CSP meta 注入分支 ─────────────────────────────

describe("HtmlSandbox CSP meta 注入（安全核查 1）", () => {
  it("23a. HTML 含 <head> 时，CSP meta 注入到 <head> 开头", () => {
    const htmlBytes = Buffer.from("<html><head><title>t</title></head><body></body></html>")
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))
    const payload = result.payload as string
    // CSP meta 必须出现在 <head> 之后、<title> 之前
    const cspPos = payload.indexOf(HTML_SANDBOX_SRCDOC_CSP_META)
    const headPos = payload.indexOf("<head>")
    const titlePos = payload.indexOf("<title>")
    expect(cspPos).toBeGreaterThan(headPos)
    expect(cspPos).toBeLessThan(titlePos)
  })

  it("23b. HTML 无 <head> 但有 <html> 时，注入 <head> 包裹 CSP meta", () => {
    const htmlBytes = Buffer.from("<html><body>x</body></html>")
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))
    const payload = result.payload as string
    expect(payload).toContain("<head>" + HTML_SANDBOX_SRCDOC_CSP_META + "</head>")
    // <head> 必须出现在 <html> 之后、<body> 之前
    const headPos = payload.indexOf("<head>")
    const htmlPos = payload.indexOf("<html>")
    const bodyPos = payload.indexOf("<body>")
    expect(headPos).toBeGreaterThan(htmlPos)
    expect(headPos).toBeLessThan(bodyPos)
  })

  it("23c. HTML 无 <html> 标签时，CSP meta 注入到文档开头", () => {
    const htmlBytes = Buffer.from("<div>frag</div>")
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))
    const payload = result.payload as string
    expect(payload.startsWith(HTML_SANDBOX_SRCDOC_CSP_META)).toBe(true)
    expect(payload).toContain("<div>frag</div>")
  })

  it("23d. HTML 已含 CSP meta 时，不重复注入", () => {
    const existingCsp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'
    const htmlBytes = Buffer.from(`<html><head>${existingCsp}</head><body></body></html>`)
    const result = renderHtmlSandboxPreview(makeInput({
      bytes: htmlBytes,
      mediaType: "text/html",
      previewKind: "html_sandbox",
    }))
    const payload = result.payload as string
    // 不应出现第二个 CSP meta
    const matches = payload.match(/http-equiv=["']?Content-Security-Policy/gi)
    expect(matches).not.toBeNull()
    expect(matches!.length).toBe(1)
  })

  it("23e. HTML_SANDBOX_SRCDOC_CSP_META 常量内容正确", () => {
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("script-src 'none'")
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("connect-src 'none'")
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("img-src data: blob:")
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("style-src 'unsafe-inline'")
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("navigate-to 'none'")
    expect(HTML_SANDBOX_SRCDOC_CSP_META).toContain("object-src 'none'")
  })
})

// ─── 5. PDF Renderer ───────────────────────────────────────────────

describe("PdfRenderer", () => {
  it("24. PDF 成功渲染", () => {
    const result = renderPdfPreview(makeInput({
      bytes: PDF_BYTES,
      mediaType: "application/pdf",
      previewKind: "pdf",
    }))

    expect(result.kind).toBe("pdf")
    expect(result.contentType).toBe("pdf_bytes")
    expect(result.httpContentType).toBe("application/pdf")
    expect(result.payload).toBe(PDF_BYTES)
  })

  it("25. PDF 过大拒绝", () => {
    const largePdf = Buffer.alloc(PREVIEW_SECURITY_POLICY.pdf.maxByteSize + 1, 0)
    PDF_BYTES.copy(largePdf)

    expect(() =>
      renderPdfPreview(makeInput({
        bytes: largePdf,
        mediaType: "application/pdf",
        previewKind: "pdf",
      })),
    ).toThrow(PreviewRenderError)
  })

  it("26. PDF magic bytes 不匹配拒绝", () => {
    expect(() =>
      renderPdfPreview(makeInput({
        bytes: PNG_BYTES,
        mediaType: "application/pdf",
        previewKind: "pdf",
      })),
    ).toThrow(PreviewRenderError)
  })
})

// ─── 6. Metadata-only Renderer（Office/ZIP/未知）─────────────────

describe("MetadataOnlyRenderer", () => {
  it("27. Office 文档降级为 metadata_only", () => {
    const result = renderMetadataOnlyPreview(makeInput({
      bytes: Buffer.alloc(0),
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      // metadata-only 路径忽略 previewKind；用合法值避免类型噪声
      previewKind: "image",
    }))

    expect(result.contentType).toBe("metadata_only")
    expect(result.httpContentType).toBe("application/json; charset=utf-8")
    expect((result.payload as Buffer).length).toBe(0)
  })

  it("28. renderPreview 主入口对 Office 降级", () => {
    const result = renderPreview(makeInput({
      bytes: Buffer.alloc(0),
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      previewKind: "image",
    }))

    expect(result.contentType).toBe("metadata_only")
  })

  it("29. renderPreview 主入口对 ZIP 降级", () => {
    const result = renderPreview(makeInput({
      bytes: Buffer.alloc(0),
      mediaType: "application/zip",
      previewKind: "image",
    }))

    expect(result.contentType).toBe("metadata_only")
  })

  it("30. renderPreview 主入口按 previewKind 分流", () => {
    const result = renderPreview(makeInput({
      bytes: PNG_BYTES,
      mediaType: "image/png",
      previewKind: "image",
    }))

    expect(result.kind).toBe("image")
  })
})

// ─── 7. 安全策略配置验证 ───────────────────────────────────────────

describe("安全策略配置", () => {
  it("31. CSV 限制配置正确", () => {
    expect(PREVIEW_SECURITY_POLICY.csv.maxRows).toBe(100)
    expect(PREVIEW_SECURITY_POLICY.csv.maxColumns).toBe(20)
    expect(PREVIEW_SECURITY_POLICY.csv.maxCellLength).toBe(200)
  })

  it("32. 图片限制配置正确", () => {
    expect(PREVIEW_SECURITY_POLICY.image.maxByteSize).toBe(20 * 1024 * 1024)
  })

  it("33. PDF 限制配置正确", () => {
    expect(PREVIEW_SECURITY_POLICY.pdf.maxByteSize).toBe(50 * 1024 * 1024)
  })

  it("34. HTML sandbox 限制配置正确", () => {
    expect(PREVIEW_SECURITY_POLICY.htmlSandbox.maxByteSize).toBe(5 * 1024 * 1024)
  })
})
