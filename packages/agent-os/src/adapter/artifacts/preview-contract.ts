/**
 * PR-4C: 安全预览 renderer 契约
 *
 * 设计原则（用户规范 §C PR-4C）：
 * - PNG/JPEG/WebP：Hermes 授权后返回受控 image response
 * - CSV：服务端限行限列、转义后 table projection
 * - HTML：sandbox iframe、无 allow-scripts、独立 origin、严格 CSP、
 *         禁止 network/download/top navigation
 * - PDF：仅受控 viewer 或服务端栅格化页面；不允许任意 PDF script
 * - DOCX/XLSX/PPTX：首版仅 metadata + governed download，不在浏览器端解析
 * - ZIP/可执行/未知 MIME：无预览，默认 quarantine 或经批准下载
 *
 * 红线：
 * - 永远不使用 dangerouslySetInnerHTML 渲染不可信 HTML
 * - 永远不在浏览器端解析 Office 文档
 * - 永远不把 raw HTML 塞入 DOM（HTML artifact 只通过 sandbox iframe + CSP）
 * - 预览内容必须经过 Hermes 授权（grant 验证）
 * - 预览响应不暴露 storageRef / 公开 URL / connector token
 *
 * @see docs/spec PR-4 §C PR-4C
 */

/**
 * 预览渲染类型（与 ArtifactBlock.preview.kind 对齐）
 */
export type PreviewRenderKind =
  | "image"
  | "pdf"
  | "html_sandbox"
  | "table"

/**
 * 预览内容类型分类
 *
 * 决定服务端如何处理 bytes 并返回给客户端
 */
export type PreviewContentType =
  | "image_bytes" // 直接返回图片字节（Content-Type: image/*）
  | "csv_table_json" // CSV 解析为 JSON table（限行限列 + 转义）
  | "html_sandbox_payload" // HTML 字节（通过 sandbox iframe 渲染，CSP 严格）
  | "pdf_bytes" // PDF 字节（受控 viewer，CSP 限制）
  | "metadata_only" // 无预览内容，仅 metadata（Office/ZIP/未知 MIME）

/**
 * 预览渲染结果
 */
export interface PreviewRenderResult {
  /** 渲染类型 */
  kind: PreviewRenderKind
  /** 内容类型分类 */
  contentType: PreviewContentType
  /** 实际内容（image/pdf 为 bytes，csv 为 JSON，html 为 payload） */
  payload: Buffer | CsvTablePayload | string
  /** HTTP Content-Type 响应头 */
  httpContentType: string
  /** 附加 HTTP 响应头（CSP / X-Frame-Options / Sandbox 等） */
  httpHeaders: Record<string, string>
  /** 预览元数据（行/列限制等） */
  meta?: {
    rowCount?: number
    columnCount?: number
    truncated?: boolean
    maxRows?: number
    maxColumns?: number
  }
}

/**
 * CSV table 预览 payload（服务端解析 + 限行限列 + 转义）
 */
export interface CsvTablePayload {
  /** 表头行 */
  headers: string[]
  /** 数据行（已限行限列 + HTML 转义） */
  rows: string[][]
  /** 是否被截断（超过 maxRows 或 maxColumns） */
  truncated: boolean
  /** 限制配置 */
  limits: {
    maxRows: number
    maxColumns: number
    maxCellLength: number
  }
}

/**
 * 预览渲染器输入
 */
export interface PreviewRendererInput {
  /** artifact 字节流（从 storage adapter 读取） */
  bytes: Buffer
  /** MIME 类型（已通过 magic byte 校验） */
  mediaType: string
  /** 预览类型（来自 ArtifactRecord.previewKind） */
  previewKind: PreviewRenderKind
  /** workspace ID（用于审计和隔离） */
  workspaceId: string
  /** artifact ID */
  artifactId: string
  /** grant ID（已验证通过） */
  grantId: string
}

/**
 * 预览安全策略配置
 */
export const PREVIEW_SECURITY_POLICY = {
  /** CSV 预览限制 */
  csv: {
    maxRows: 100,
    maxColumns: 20,
    maxCellLength: 200,
  },
  /** 图片预览限制 */
  image: {
    maxWidth: 4096,
    maxHeight: 4096,
    maxByteSize: 20 * 1024 * 1024, // 20MB
  },
  /** PDF 预览限制 */
  pdf: {
    maxByteSize: 50 * 1024 * 1024, // 50MB
    maxPageCount: 100, // 栅格化时限制
  },
  /** HTML sandbox 预览限制 */
  htmlSandbox: {
    maxByteSize: 5 * 1024 * 1024, // 5MB
  },
} as const

/**
 * HTML sandbox 预览的严格 CSP 策略
 *
 * 禁止：script execution / network access / downloads / popups / top navigation
 */
export const HTML_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "media-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  "navigate-to 'none'",
].join("; ")

/**
 * HTML sandbox iframe 的 sandbox 属性
 *
 * 安全核查 1（PR-4C 修正）：
 * 空字符串 sandbox="" 表示最严格隔离——不允许任何能力：
 * 不允许 scripts / same-origin / forms / popups / top-navigation / downloads / presentation
 *
 * 不要添加任何 allow-* token：
 * - allow-scripts：禁止（不允许 JS 执行）
 * - allow-same-origin：禁止（防止 iframe 访问父页面 origin）
 * - allow-forms：禁止（不允许表单提交）
 * - allow-popups：禁止（不允许弹窗）
 * - allow-top-navigation：禁止（不允许顶层导航）
 * - allow-downloads：禁止（不允许下载）
 */
export const HTML_SANDBOX_IFRAME_ATTRS = "sandbox"

/**
 * 安全核查 1（PR-4C 修正）：HTML srcDoc 内部强制 CSP meta
 *
 * iframe srcDoc 不会自动继承 HTTP response header 的 CSP，
 * 必须在 HTML 文档内部注入 CSP meta 标签才能保护最终渲染的文档。
 *
 * 这条 CSP 与 HTML_SANDBOX_CSP（HTTP response header）配合使用：
 * - HTTP response CSP 保护 preview-content 路由本身的响应
 * - srcDoc 内 CSP meta 保护 iframe 内部渲染的 HTML 文档
 *
 * 允许的来源：
 * - img-src data: blob:（允许内联图片，但不允许网络图片）
 * - style-src 'unsafe-inline'（允许内联样式）
 * - font-src data:（允许 data URL 字体）
 *
 * 禁止的来源：
 * - script-src 'none'（禁止 JS 执行）
 * - connect-src 'none'（禁止 fetch/XHR/WebSocket）
 * - media-src 'none'（禁止媒体）
 * - object-src 'none'（禁止插件）
 * - frame-src 'none'（禁止嵌套 iframe）
 * - form-action 'none'（禁止表单提交）
 * - base-uri 'none'（禁止 base 标签）
 * - navigate-to 'none'（禁止导航）
 */
export const HTML_SANDBOX_SRCDOC_CSP_META =
  '<meta http-equiv="Content-Security-Policy" ' +
  'content="default-src \'none\'; script-src \'none\'; connect-src \'none\'; ' +
  'img-src data: blob:; style-src \'unsafe-inline\'; ' +
  'font-src data:; media-src \'none\'; object-src \'none\'; ' +
  'base-uri \'none\'; form-action \'none\'; frame-src \'none\'; ' +
  'navigate-to \'none\'">'

/**
 * 判断 MIME 是否支持预览
 */
export function isPreviewable(mediaType: string): boolean {
  return inferPreviewRenderKind(mediaType) !== null
}

/**
 * 从 MIME 推导预览渲染类型
 */
export function inferPreviewRenderKind(mediaType: string): PreviewRenderKind | null {
  // 图片类型
  if (
    mediaType === "image/png" ||
    mediaType === "image/jpeg" ||
    mediaType === "image/webp" ||
    mediaType === "image/gif"
  ) {
    return "image"
  }

  // CSV 表格
  if (mediaType === "text/csv" || mediaType === "application/csv") {
    return "table"
  }

  // PDF
  if (mediaType === "application/pdf") {
    return "pdf"
  }

  // HTML（仅 sandbox 预览）
  if (mediaType === "text/html") {
    return "html_sandbox"
  }

  // Office / ZIP / 可执行 / 未知 MIME → 不支持预览
  return null
}

/**
 * 判断 MIME 是否属于 Office 文档（首版仅 metadata + download）
 */
export function isOfficeDocument(mediaType: string): boolean {
  return (
    mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mediaType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mediaType === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    mediaType === "application/msword" ||
    mediaType === "application/vnd.ms-excel" ||
    mediaType === "application/vnd.ms-powerpoint"
  )
}

/**
 * 判断 MIME 是否属于危险类型（无预览，默认 quarantine 或经批准下载）
 */
export function isDangerousMime(mediaType: string): boolean {
  const dangerous = [
    "application/zip",
    "application/x-zip-compressed",
    "application/x-rar-compressed",
    "application/x-7z-compressed",
    "application/x-tar",
    "application/gzip",
    "application/x-msdownload",
    "application/x-msdos-program",
    "application/x-executable",
    "application/x-sh",
    "application/x-bat",
    "application/x-csh",
  ]
  return dangerous.includes(mediaType)
}
