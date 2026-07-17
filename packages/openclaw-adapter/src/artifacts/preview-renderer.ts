/**
 * PR-4C: 各格式预览 renderer 实现
 *
 * 渲染器职责：
 * - 接收已验证 grant 的预览请求
 * - 从 storage adapter 读取 bytes
 * - 按格式安全处理（限行限列 / CSP / 字节校验）
 * - 返回 PreviewRenderResult（不暴露 storageRef）
 *
 * 安全边界：
 * - Image：直接返回字节，Content-Type 严格匹配
 * - CSV：服务端解析 + 限行限列 + HTML 转义
 * - HTML：通过 sandbox iframe + 严格 CSP（不渲染到 DOM）
 * - PDF：返回字节给受控 viewer（CSP 限制）
 * - Office/ZIP/未知：返回 metadata_only
 */
import {
  type PreviewRendererInput,
  type PreviewRenderResult,
  type CsvTablePayload,
  PREVIEW_SECURITY_POLICY,
  HTML_SANDBOX_CSP,
  HTML_SANDBOX_SRCDOC_CSP_META,
  isOfficeDocument,
  isDangerousMime,
} from "./preview-contract"
import { validateMagicBytes } from "./integrity"

// ============================================================
// Image Renderer（PNG/JPEG/WebP/GIF）
// ============================================================

/**
 * 图片预览渲染器
 *
 * 安全策略：
 * - magic byte 校验（防止伪装）
 * - 字节大小限制（20MB）
 * - Content-Type 严格匹配 mediaType
 * - 不设置 Content-Disposition: attachment（避免下载）
 * - 设置 X-Content-Type-Options: nosniff
 */
export function renderImagePreview(input: PreviewRendererInput): PreviewRenderResult {
  const { bytes, mediaType } = input

  // 字节大小检查
  if (bytes.length > PREVIEW_SECURITY_POLICY.image.maxByteSize) {
    throw new PreviewRenderError(
      "IMAGE_TOO_LARGE",
      `Image exceeds max size ${PREVIEW_SECURITY_POLICY.image.maxByteSize} bytes`,
    )
  }

  // magic byte 校验
  const magicResult = validateMagicBytes(bytes, mediaType)
  if (!magicResult.valid) {
    throw new PreviewRenderError(
      "MAGIC_BYTES_MISMATCH",
      "Image magic bytes do not match declared mediaType",
    )
  }

  return {
    kind: "image",
    contentType: "image_bytes",
    payload: bytes,
    httpContentType: mediaType,
    httpHeaders: {
      "X-Content-Type-Options": "nosniff",
      // 安全核查 2：preview grant 一次性消费，响应不缓存
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'",
    },
  }
}

// ============================================================
// CSV Renderer（服务端限行限列 + 转义）
// ============================================================

/**
 * CSV 预览渲染器
 *
 * 安全策略：
 * - 服务端解析 CSV（不使用客户端解析）
 * - 限行：maxRows=100
 * - 限列：maxColumns=20
 * - 限单元格长度：maxCellLength=200
 * - HTML 转义所有单元格内容（防止 XSS）
 * - 返回 JSON table payload（不返回原始 CSV 文本）
 */
export function renderCsvPreview(input: PreviewRendererInput): PreviewRenderResult {
  const { bytes } = input
  const limits = PREVIEW_SECURITY_POLICY.csv

  // 解析 CSV
  const csvText = bytes.toString("utf-8")
  const parsed = parseCsv(csvText)

  // 限列
  const headers = parsed.headers.slice(0, limits.maxColumns)
  const columnsTruncated = parsed.headers.length > limits.maxColumns

  // 限行
  const rows = parsed.rows.slice(0, limits.maxRows).map((row) =>
    row.slice(0, limits.maxColumns).map((cell) => {
      // 限单元格长度 + HTML 转义
      const truncated = cell.length > limits.maxCellLength
        ? cell.slice(0, limits.maxCellLength) + "…"
        : cell
      return htmlEscape(truncated)
    }),
  )
  const rowsTruncated = parsed.rows.length > limits.maxRows

  const payload: CsvTablePayload = {
    headers: headers.map(htmlEscape),
    rows,
    truncated: rowsTruncated || columnsTruncated,
    limits: {
      maxRows: limits.maxRows,
      maxColumns: limits.maxColumns,
      maxCellLength: limits.maxCellLength,
    },
  }

  return {
    kind: "table",
    contentType: "csv_table_json",
    payload,
    httpContentType: "application/json; charset=utf-8",
    httpHeaders: {
      "X-Content-Type-Options": "nosniff",
      // 安全核查 2：preview grant 一次性消费，响应不缓存
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
    meta: {
      rowCount: rows.length,
      columnCount: headers.length,
      truncated: payload.truncated,
      maxRows: limits.maxRows,
      maxColumns: limits.maxColumns,
    },
  }
}

/**
 * 简单 CSV 解析（支持引号转义）
 */
function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0)
  if (lines.length === 0) {
    return { headers: [], rows: [] }
  }

  const headers = parseCsvLine(lines[0])
  const rows = lines.slice(1).map(parseCsvLine)

  return { headers, rows }
}

/**
 * 解析单行 CSV（支持引号包裹和转义）
 */
function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ""
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const char = line[i]

    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += char
      }
    } else {
      if (char === '"') {
        inQuotes = true
      } else if (char === ",") {
        cells.push(current)
        current = ""
      } else {
        current += char
      }
    }
  }

  cells.push(current)
  return cells
}

/**
 * HTML 转义（防止 XSS）
 */
function htmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;")
}

// ============================================================
// HTML Sandbox Renderer（sandbox iframe + 严格 CSP）
// ============================================================

/**
 * HTML sandbox 预览渲染器
 *
 * 安全策略（安全核查 1 修正）：
 * - 字节大小限制（5MB）
 * - 返回 HTML payload，但客户端必须通过 sandbox iframe 渲染
 * - HTTP response CSP 保护 preview-content 路由响应
 * - srcDoc 内部 CSP meta 保护 iframe 最终渲染的文档（关键：srcDoc 不继承 HTTP CSP）
 * - 禁止 JS 执行 / 网络访问 / 下载 / 弹窗 / 顶层导航
 *
 * CSP meta 注入规则：
 * - 如果 HTML 已含 CSP meta，保留第一个（不覆盖已有的）
 * - 如果 HTML 无 CSP meta，在 <head> 之后或文档开头注入
 * - 确保 CSP meta 是 <head> 中第一个子元素（CSP 必须在 DOM 解析前生效）
 */
export function renderHtmlSandboxPreview(input: PreviewRendererInput): PreviewRenderResult {
  const { bytes } = input

  // 字节大小检查
  if (bytes.length > PREVIEW_SECURITY_POLICY.htmlSandbox.maxByteSize) {
    throw new PreviewRenderError(
      "HTML_TOO_LARGE",
      `HTML exceeds max size ${PREVIEW_SECURITY_POLICY.htmlSandbox.maxByteSize} bytes`,
    )
  }

  const rawHtml = bytes.toString("utf-8")
  // 安全核查 1：注入 CSP meta 到 srcDoc（iframe srcDoc 不继承 HTTP response CSP）
  const htmlPayload = injectCspMeta(rawHtml)

  return {
    kind: "html_sandbox",
    contentType: "html_sandbox_payload",
    payload: htmlPayload,
    httpContentType: "text/html; charset=utf-8",
    httpHeaders: {
      "Content-Security-Policy": HTML_SANDBOX_CSP,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  }
}

/**
 * 安全核查 1：在 HTML 文档中注入 CSP meta 标签
 *
 * iframe srcDoc 渲染的文档不会自动继承 HTTP response header 的 CSP，
 * 必须在 HTML 内部注入 CSP meta 才能保护最终渲染。
 *
 * 注入策略：
 * 1. 如果 HTML 已含 http-equiv="Content-Security-Policy" meta，保留首个（不重复注入）
 * 2. 如果有 <head>，在 <head> 开头注入（CSP 必须在 DOM 解析前生效）
 * 3. 如果无 <head> 但有 <html>，在 <html> 之后注入
 * 4. 否则在文档开头注入
 */
function injectCspMeta(html: string): string {
  // 已含 CSP meta 则不重复注入
  if (/http-equiv=["']?Content-Security-Policy/i.test(html)) {
    return html
  }

  // 在 <head> 开头注入（首选位置，CSP 必须在 DOM 解析前生效）
  const headMatch = html.match(/<head[^>]*>/i)
  if (headMatch && headMatch.index !== undefined) {
    const insertPos = headMatch.index + headMatch[0].length
    return html.slice(0, insertPos) + HTML_SANDBOX_SRCDOC_CSP_META + html.slice(insertPos)
  }

  // 无 <head> 但有 <html>，在 <html> 之后注入
  const htmlTagMatch = html.match(/<html[^>]*>/i)
  if (htmlTagMatch && htmlTagMatch.index !== undefined) {
    const insertPos = htmlTagMatch.index + htmlTagMatch[0].length
    return (
      html.slice(0, insertPos) +
      "<head>" + HTML_SANDBOX_SRCDOC_CSP_META + "</head>" +
      html.slice(insertPos)
    )
  }

  // 无 <html> 标签，在文档开头注入
  return HTML_SANDBOX_SRCDOC_CSP_META + html
}

// ============================================================
// PDF Renderer（受控 viewer / 字节返回）
// ============================================================

/**
 * PDF 预览渲染器
 *
 * 安全策略：
 * - 字节大小限制（50MB）
 * - magic byte 校验（确保是 PDF）
 * - 返回 PDF 字节给受控 viewer
 * - CSP 限制：禁止 script 执行
 * - 首版不支持栅格化，仅返回字节；后续由 OpenClaw renderer 生成 PNG 预览
 */
export function renderPdfPreview(input: PreviewRendererInput): PreviewRenderResult {
  const { bytes, mediaType } = input

  // 字节大小检查
  if (bytes.length > PREVIEW_SECURITY_POLICY.pdf.maxByteSize) {
    throw new PreviewRenderError(
      "PDF_TOO_LARGE",
      `PDF exceeds max size ${PREVIEW_SECURITY_POLICY.pdf.maxByteSize} bytes`,
    )
  }

  // magic byte 校验
  const magicResult = validateMagicBytes(bytes, mediaType)
  if (!magicResult.valid) {
    throw new PreviewRenderError(
      "MAGIC_BYTES_MISMATCH",
      "PDF magic bytes do not match declared mediaType",
    )
  }

  return {
    kind: "pdf",
    contentType: "pdf_bytes",
    payload: bytes,
    httpContentType: "application/pdf",
    httpHeaders: {
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; plugin-src 'self'",
      // 安全核查 2：preview grant 一次性消费，响应不缓存
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  }
}

// ============================================================
// Metadata-only Renderer（Office/ZIP/未知 MIME）
// ============================================================

/**
 * Metadata-only 渲染器（Office/ZIP/未知 MIME）
 *
 * 安全策略：
 * - 不返回任何字节内容
 * - 不在浏览器端解析 Office 文档
 * - ZIP/可执行文件默认无预览
 * - 仅允许 governed download
 */
export function renderMetadataOnlyPreview(input: PreviewRendererInput): PreviewRenderResult {
  const { mediaType } = input

  return {
    kind: "image", // 占位，实际不渲染
    contentType: "metadata_only",
    payload: Buffer.alloc(0),
    httpContentType: "application/json; charset=utf-8",
    httpHeaders: {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
    meta: {
      rowCount: 0,
      columnCount: 0,
      truncated: false,
    },
  }
}

// ============================================================
// Preview Renderer 主入口
// ============================================================

/**
 * 预览渲染错误
 */
export class PreviewRenderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "PreviewRenderError"
  }
}

/**
 * 根据预览类型选择 renderer
 *
 * 主入口：被 GET /api/artifacts/[artifactId]/preview-content 调用
 */
export function renderPreview(input: PreviewRendererInput): PreviewRenderResult {
  const { previewKind, mediaType } = input

  // Office / 危险 MIME → metadata only
  if (isOfficeDocument(mediaType) || isDangerousMime(mediaType)) {
    return renderMetadataOnlyPreview(input)
  }

  switch (previewKind) {
    case "image":
      return renderImagePreview(input)
    case "table":
      return renderCsvPreview(input)
    case "html_sandbox":
      return renderHtmlSandboxPreview(input)
    case "pdf":
      return renderPdfPreview(input)
    default:
      return renderMetadataOnlyPreview(input)
  }
}
