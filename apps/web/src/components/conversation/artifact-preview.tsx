"use client"

/**
 * PR-4C: ArtifactPreview 组件 —— 受控预览渲染
 *
 * 安全设计（用户规范 §C PR-4C）：
 * - 图片：直接 <img> 渲染（bytes → blob URL → img src）
 * - CSV：渲染为 HTML table（服务端已限行限列 + 转义）
 * - HTML：sandbox iframe + srcdoc + 严格 CSP（不渲染到 DOM，不执行 JS）
 * - PDF：<iframe> 受控 viewer（CSP 限制 plugin）
 * - Office/ZIP/未知：显示"预览不可用"提示
 *
 * 红线：
 * - 永远不使用 dangerouslySetInnerHTML 渲染不可信 HTML
 * - HTML 预览只通过 sandbox iframe（无 allow-scripts / allow-same-origin）
 * - 预览内容通过 Hermes preview-content API 获取（携带 grant）
 * - 不直接访问 storage / connector
 */
import { useState, useCallback, useRef, useEffect, useMemo } from "react"
import { FileText, Loader2, AlertTriangle, Table, FileImage, Code2 } from "lucide-react"
import type { ArtifactBlock } from "@orrix/agent-os/event-contracts"

interface ArtifactPreviewProps {
  block: ArtifactBlock
  grantId: string
  onClose: () => void
}

type PreviewState =
  | { status: "loading" }
  | { status: "success"; kind: string; payload: ArrayBuffer | string; truncated?: boolean; rowCount?: number; columnCount?: number }
  | { status: "error"; message: string; code?: string }

export function ArtifactPreview({ block, grantId, onClose }: ArtifactPreviewProps) {
  const [state, setState] = useState<PreviewState>({ status: "loading" })
  const iframeRef = useRef<HTMLIFrameElement | null>(null)

  const fetchPreview = useCallback(async () => {
    setState({ status: "loading" })

    try {
      // 安全核查 2：grant token 走请求头（不写入 query string / localStorage / 日志）
      const response = await fetch(
        `/api/artifacts/${block.artifactId}/preview-content`,
        {
          method: "GET",
          headers: { "X-Preview-Grant": grantId },
        },
      )

      if (!response.ok) {
        const errorText = await response.text().catch(() => "Preview failed")
        setState({
          status: "error",
          message: errorText,
          code: response.status.toString(),
        })
        return
      }

      const contentType = response.headers.get("Content-Type") ?? ""
      const previewKind = response.headers.get("X-Preview-Kind") ?? block.preview.kind
      const truncated = response.headers.get("X-Preview-Truncated") === "true"
      const rowCount = response.headers.get("X-Preview-Row-Count")
      const columnCount = response.headers.get("X-Preview-Column-Count")

      // CSV table → JSON
      if (contentType.includes("application/json")) {
        const json = await response.json()
        setState({
          status: "success",
          kind: previewKind,
          payload: JSON.stringify(json),
          truncated,
          rowCount: rowCount ? parseInt(rowCount, 10) : undefined,
          columnCount: columnCount ? parseInt(columnCount, 10) : undefined,
        })
        return
      }

      // 图片 / PDF / HTML → ArrayBuffer
      const buffer = await response.arrayBuffer()
      setState({
        status: "success",
        kind: previewKind,
        payload: buffer,
        truncated,
        rowCount: rowCount ? parseInt(rowCount, 10) : undefined,
        columnCount: columnCount ? parseInt(columnCount, 10) : undefined,
      })
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : "Unknown error",
      })
    }
  }, [block.artifactId, block.preview.kind, grantId])

  // 挂载 / artifact / grant 变更时发起受控预览请求（与服务端同步，属正当 effect 用途）
  // 使用 ref 防止 React StrictMode 双调用导致同一 grant 被消费两次（第一次 200 消费 grant，第二次 403）
  const lastFetchKeyRef = useRef<string | null>(null)
  useEffect(() => {
    const fetchKey = `${block.artifactId}:${grantId}`
    if (lastFetchKeyRef.current === fetchKey) return
    lastFetchKeyRef.current = fetchKey
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchPreview()
  }, [fetchPreview, block.artifactId, grantId])

  return (
    <div
      data-testid="artifact-preview-container"
      className="mt-3 rounded-lg border border-border bg-background p-3"
    >
      {/* 顶部：标题 + 关闭按钮 */}
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FileImage className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm font-medium">预览：{block.title}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-xs text-muted-foreground hover:text-foreground"
          aria-label="关闭预览"
        >
          ✕ 关闭
        </button>
      </div>

      {/* 预览内容 */}
      {state.status === "loading" && (
        <div data-testid="artifact-preview-loading" className="flex items-center justify-center py-8 text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
          加载预览中…
        </div>
      )}

      {state.status === "error" && (
        <div data-testid="artifact-preview-error" className="flex items-center gap-2 py-4 text-sm text-red-500">
          <AlertTriangle className="size-4" aria-hidden="true" />
          <span>预览失败：{state.message}</span>
          {state.code && (
            <span className="text-xs text-muted-foreground">（{state.code}）</span>
          )}
        </div>
      )}

      {state.status === "success" && (
        <div data-testid="artifact-preview-success">
          <PreviewContent state={state} iframeRef={iframeRef} block={block} />
        </div>
      )}
    </div>
  )
}

// ============================================================
// 预览内容渲染（按 kind 分流）
// ============================================================

interface PreviewContentProps {
  state: Extract<PreviewState, { status: "success" }>
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  block: ArtifactBlock
}

function PreviewContent({ state, iframeRef, block }: PreviewContentProps) {
  // CSV table → HTML table
  if (state.kind === "table") {
    return <CsvTableView json={state.payload as string} truncated={state.truncated} />
  }

  // HTML sandbox → iframe（不渲染到 DOM）
  if (state.kind === "html_sandbox") {
    return <HtmlSandboxView buffer={state.payload as ArrayBuffer} iframeRef={iframeRef} />
  }

  // 图片 → <img>
  if (state.kind === "image") {
    return <ImageView buffer={state.payload as ArrayBuffer} mediaType={block.file.mediaType} />
  }

  // PDF → iframe（受控 viewer，安全核查 3：sandbox="" 隔离）
  if (state.kind === "pdf") {
    return <PdfView buffer={state.payload as ArrayBuffer} />
  }

  // metadata_only
  return (
    <div className="py-4 text-center text-sm text-muted-foreground">
      <Code2 className="mx-auto mb-2 size-6" aria-hidden="true" />
      此文件类型不支持预览，请通过受控下载获取
    </div>
  )
}

// ============================================================
// 图片视图
// ============================================================

function ImageView({
  buffer,
  mediaType,
}: {
  buffer: ArrayBuffer
  mediaType: string
}) {
  // 安全核查 2：blob URL 由 useMemo 派生（避免 effect 内 setState），cleanup effect 负责 revoke
  const url = useMemo(() => {
    const blob = new Blob([buffer], { type: mediaType })
    return URL.createObjectURL(blob)
  }, [buffer, mediaType])

  // 卸载或 url 变更时回收上一条 blob URL
  useEffect(() => {
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [url])

  return (
    <div className="flex justify-center" data-testid="artifact-image-preview-wrapper">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt="Artifact preview"
        referrerPolicy="no-referrer"
        className="max-h-96 max-w-full rounded border border-border"
        data-testid="artifact-image-preview"
      />
    </div>
  )
}

// ============================================================
// CSV table 视图
// ============================================================

function CsvTableView({
  json,
  truncated,
}: {
  json: string
  truncated?: boolean
}) {
  let payload: { headers: string[]; rows: string[][]; truncated: boolean; limits: { maxRows: number; maxColumns: number; maxCellLength: number } }
  try {
    payload = JSON.parse(json)
  } catch {
    return <div className="py-4 text-sm text-red-500">CSV 解析失败</div>
  }

  return (
    <div data-testid="artifact-csv-preview">
      <div className="mb-2 text-xs text-muted-foreground">
        <Table className="inline size-3 mr-1" aria-hidden="true" />
        表格预览：{payload.headers.length} 列 × {payload.rows.length} 行
        {truncated && <span className="ml-2 text-amber-500">⚠ 已截断（最大 {payload.limits.maxRows} 行 × {payload.limits.maxColumns} 列）</span>}
      </div>
      <div className="max-h-96 overflow-auto rounded border border-border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted/50">
            <tr>
              {payload.headers.map((header, i) => (
                <th key={i} className="border-b border-border px-2 py-1 text-left font-medium">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {payload.rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="hover:bg-muted/30">
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="border-b border-border/50 px-2 py-1">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ============================================================
// HTML sandbox 视图（iframe，不渲染到 DOM）
// ============================================================

/**
 * G7 修复：HTML srcDoc 大小护栏。
 * 此前 HTML 整篇进 srcDoc 无上限（CSV 有限流，HTML 没有），超大 artifact
 * 会导致主线程长时间解码 + iframe 渲染卡顿。超过阈值时截断并提示，
 * 与 CSV 截断提示样式对齐。截断产生的残缺标签由浏览器容错处理，
 * sandbox="" 保证即便内容异常也无法执行脚本/联网/导航。
 */
const HTML_SANDBOX_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

function HtmlSandboxView({
  buffer,
  iframeRef,
}: {
  buffer: ArrayBuffer
  iframeRef: React.RefObject<HTMLIFrameElement | null>
}) {
  // 将 ArrayBuffer 转为 utf-8 用于 srcdoc（避免使用 blob URL，确保 sandbox 生效）
  const truncated = buffer.byteLength > HTML_SANDBOX_MAX_BYTES
  const bytes = new Uint8Array(
    buffer,
    0,
    truncated ? HTML_SANDBOX_MAX_BYTES : buffer.byteLength,
  )
  let htmlContent = ""
  try {
    // 非 fatal 解码：截断点落在多字节字符中间时以 U+FFFD 兜底，不抛异常
    htmlContent = new TextDecoder("utf-8").decode(bytes)
  } catch {
    htmlContent = "<p>HTML 解码失败</p>"
  }
  if (truncated) {
    htmlContent += "\n<!-- artifact-html-truncated -->"
  }

  return (
    <div data-testid="artifact-html-sandbox-preview">
      <div className="mb-2 text-xs text-muted-foreground">
        <AlertTriangle className="inline size-3 mr-1 text-amber-500" aria-hidden="true" />
        HTML 预览：沙盒模式（禁止 JS / 网络 / 下载 / 顶层导航）
        {truncated && (
          <span className="ml-2 text-amber-500">⚠ 内容超大已截断（最大 2 MB），完整内容请下载查看</span>
        )}
      </div>
      <iframe
        ref={iframeRef}
        // 严格 sandbox：不包含 allow-scripts / allow-same-origin / allow-popups / allow-top-navigation
        sandbox=""
        srcDoc={htmlContent}
        referrerPolicy="no-referrer"
        className="h-96 w-full rounded border border-border"
        title="HTML artifact preview (sandboxed)"
        data-testid="artifact-html-sandbox-iframe"
      />
    </div>
  )
}

// ============================================================
// PDF 视图（受控 viewer）
// ============================================================

function PdfView({
  buffer,
}: {
  buffer: ArrayBuffer
}) {
  // 安全核查 2：blob URL 由 useMemo 派生（避免 effect 内 setState），cleanup effect 负责 revoke
  const url = useMemo(() => {
    const blob = new Blob([buffer], { type: "application/pdf" })
    return URL.createObjectURL(blob)
  }, [buffer])

  // 卸载或 url 变更时回收上一条 blob URL
  useEffect(() => {
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [url])

  return (
    <div data-testid="artifact-pdf-preview">
      <div className="mb-2 text-xs text-muted-foreground">
        <FileText className="inline size-3 mr-1" aria-hidden="true" />
        PDF 预览：受控 viewer（sandbox 隔离，禁止 script 执行）
      </div>
      {/*
        安全核查 3：sandbox="" 为最严格隔离，不放宽任何能力。
        浏览器内置 PDF viewer 依赖 script，可能在 sandbox 下无法渲染；
        此为预期行为——不放宽 sandbox，按规范安全降级（见下方提示）。
      */}
      <iframe
        src={url}
        sandbox=""
        referrerPolicy="no-referrer"
        className="h-96 w-full rounded border border-border"
        title="PDF artifact preview (controlled viewer)"
        data-testid="artifact-pdf-iframe"
      />
      <p className="mt-2 text-xs text-muted-foreground">
        若 PDF 未显示，系沙盒隔离所致；请通过受控下载获取（不放宽 sandbox）。
      </p>
    </div>
  )
}
