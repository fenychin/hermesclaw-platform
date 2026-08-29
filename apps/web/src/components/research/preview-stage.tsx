"use client"

/**
 * Stage 4: Preview（报告预览）
 *
 * UX 形态（Gemini 截图复刻）：
 * - 顶部 tab：Markdown / HTML 切换
 * - 右上角：[下载 .md/.html] [全屏] [代码]（仅 HTML 模式显示代码按钮）
 * - Markdown 模式：用现有 MarkdownRenderer 渲染（Streamdown）+ 浮动 TOC
 * - HTML 模式：
 *   - 预览：<iframe sandbox="" srcDoc={html} />（CLAUDE.md §14 红线：禁止 JS）
 *   - 代码：<pre><code>{html}</code></pre> + Shiki 高亮
 *
 * HTML 自动渲染：进入 stage 时若 session.preview.htmlReport 为空，调用 /api/search/research/render-html。
 */

import { useEffect, useMemo, useState, useCallback } from "react"
import dynamic from "next/dynamic"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  Download,
  Maximize2,
  Code2,
  Eye,
  FileText,
  Loader2,
  AlertCircle,
} from "lucide-react"
import { toast } from "sonner"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { fetchWithWorkspace } from "@/lib/api-client"
import type {
  RenderHtmlResponse,
  SourceFoundEvent,
} from "@orrix/agent-os/event-contracts"

// MarkdownRenderer 懒加载（与对话区复用同一份）
const MarkdownRenderer = dynamic(
  () =>
    import("@/components/common/markdown-renderer").then(
      (m) => m.MarkdownRenderer,
    ),
  { ssr: false },
)

// ─── 主组件 ──────────────────────────────────────────────────────

export function PreviewStage() {
  const session = useResearchStudioStore((s) => s.session)
  const setHtmlReport = useResearchStudioStore((s) => s.setHtmlReport)
  const setHtmlLoading = useResearchStudioStore((s) => s.setHtmlLoading)
  const setHtmlError = useResearchStudioStore((s) => s.setHtmlError)

  const synthesis = session?.preview?.markdownSynthesis ?? session?.stream?.synthesis ?? ""
  const htmlReport = session?.preview?.htmlReport
  const htmlLoading = session?.preview?.htmlLoading
  const htmlError = session?.preview?.htmlError

  const [tab, setTab] = useState<"markdown" | "html">("markdown")
  const [htmlMode, setHtmlMode] = useState<"preview" | "code">("preview")
  const [fullscreen, setFullscreen] = useState(false)

  const foundSources = session?.stream?.foundSources ?? []
  // HTML 渲染时需要聚合所有 found_sources 的 URL 列表（stage 3 累计）
  const sourceUrls = useMemo(
    () => Array.from(new Set(foundSources.map((s: SourceFoundEvent) => s.url))),
    [foundSources],
  )

  // ─── HTML 自动渲染触发 ──────────────────────────────────────
  const requestHtml = useCallback(async () => {
    if (!synthesis.trim()) {
      toast.error("暂无报告内容")
      return
    }
    if (htmlReport || htmlLoading) return
    setHtmlLoading(true)
    try {
      const res = await fetchWithWorkspace("/api/search/research/render-html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          synthesis,
          topic: session?.topic ?? "",
          sourceUrls,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success || !json.data) {
        const err = json.error || `HTTP ${res.status}`
        setHtmlError(err)
        toast.error("HTML 报告生成失败", { description: err })
        return
      }
      const data = json.data as RenderHtmlResponse
      setHtmlReport({
        html: data.html,
        kpiMetrics: data.kpiMetrics ?? [],
      })
      // 警告透传
      if (data.warnings.length > 0) {
        toast.warning("HTML 报告含警告", {
          description: data.warnings.slice(0, 2).join("；"),
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setHtmlError(msg)
      toast.error("网络错误", { description: msg })
    }
  }, [synthesis, sourceUrls, htmlReport, htmlLoading, setHtmlLoading, setHtmlReport, setHtmlError, session?.topic])

  // 切到 HTML tab 时若未生成则自动触发
  useEffect(() => {
    if (tab === "html" && !htmlReport && !htmlLoading && !htmlError) {
      void requestHtml()
    }
  }, [tab, htmlReport, htmlLoading, htmlError, requestHtml])

  // ─── 工具函数 ──────────────────────────────────────────────
  const downloadFile = useCallback(
    (content: string, filename: string, mime: string) => {
      const blob = new Blob([content], { type: `${mime};charset=utf-8` })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
      toast.success(`已下载 ${filename}`)
    },
    [],
  )

  const handleDownloadMd = () => {
    if (!synthesis) return
    const header = `# 深度研究报告：${session?.topic ?? ""}\n\n`
    const md = `${header}${synthesis}`
    downloadFile(md, `research-${(session?.topic ?? "report").slice(0, 20)}.md`, "text/markdown")
  }

  const handleDownloadHtml = () => {
    if (!htmlReport) return
    downloadFile(htmlReport, `research-${(session?.topic ?? "report").slice(0, 20)}.html`, "text/html")
  }

  // ─── 渲染：标题区 ──────────────────────────────────────────
  const ResearchHeader = (
    <div className="px-5 py-3 border-b border-border/60 bg-card">
      <div className="flex items-start gap-2 mb-1">
        <FileText className="size-4 text-primary mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground truncate">
            {session?.topic ?? "研究报告"}
          </div>
          {session?.preview?.kpiMetrics && session.preview.kpiMetrics.length > 0 && (
            <div className="grid grid-cols-4 gap-1.5 mt-2">
              {session.preview.kpiMetrics.slice(0, 4).map((kpi, i) => (
                <div
                  key={i}
                  className={cn(
                    "px-2 py-1.5 rounded-md border bg-background",
                    kpi.sentiment === "positive"
                      ? "border-success/30 bg-success/5"
                      : kpi.sentiment === "negative"
                      ? "border-destructive/30 bg-destructive/5"
                      : "border-border",
                  )}
                >
                  <div className="text-[9px] text-muted-foreground line-clamp-1">{kpi.label}</div>
                  <div className="text-sm font-bold text-foreground">{kpi.value}</div>
                  {kpi.delta && (
                    <div className="text-[9px] text-muted-foreground truncate">{kpi.delta}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )

  // ─── 渲染主体：tab + 工具栏 + 内容 ──────────────────────────
  return (
    <div className="flex flex-col h-full">
      {ResearchHeader}

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "markdown" | "html")}
        className="flex flex-col flex-1 min-h-0"
      >
        {/* tab + 工具栏 */}
        <div className="flex items-center justify-between px-5 py-2 border-b border-border/60 bg-muted/30">
          <TabsList>
            <TabsTrigger value="markdown" className="text-xs">
              <FileText className="size-3 mr-1" />
              Markdown
            </TabsTrigger>
            <TabsTrigger value="html" className="text-xs">
              <Code2 className="size-3 mr-1" />
              HTML
            </TabsTrigger>
          </TabsList>

          {/* 工具按钮 */}
          <div className="flex items-center gap-1">
            {tab === "html" && htmlReport && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setHtmlMode((m) => (m === "preview" ? "code" : "preview"))}
                title="切换代码/预览"
                className="h-7 px-2"
              >
                {htmlMode === "preview" ? (
                  <>
                    <Code2 className="size-3.5 mr-1" /> 代码
                  </>
                ) : (
                  <>
                    <Eye className="size-3.5 mr-1" /> 预览
                  </>
                )}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => downloadFile(`${"# Markdown\n\n"}${synthesis}`, "research.md", "text/markdown")}
              disabled={!synthesis}
              title="下载 Markdown"
              className="h-7 px-2"
            >
              <Download className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFullscreen(true)}
              disabled={tab === "html" && !htmlReport}
              title="全屏显示"
              className="h-7 px-2"
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Markdown 内容 */}
        <TabsContent
          value="markdown"
          className="flex-1 min-h-0 overflow-auto m-0"
        >
          <div className="px-5 py-4 max-w-none">
            {synthesis ? (
              <MarkdownRenderer content={synthesis} />
            ) : (
              <div className="text-sm text-muted-foreground text-center py-12">
                暂无报告内容
              </div>
            )}
          </div>
        </TabsContent>

        {/* HTML 内容 */}
        <TabsContent
          value="html"
          className="flex-1 min-h-0 overflow-hidden m-0"
        >
          {htmlLoading ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[300px]">
              <Loader2 className="size-7 text-primary animate-spin mb-3" />
              <div className="text-sm text-muted-foreground">
                AI 助手正在生成 HTML 报告…
              </div>
              <div className="text-xs text-muted-foreground/70 mt-1">
                顶部 KPI 卡 + 5 个 Tab 的可视化（纯 CSS 实现）
              </div>
            </div>
          ) : htmlError ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[300px] p-6 text-center">
              <AlertCircle className="size-6 text-destructive mb-2" />
              <div className="text-sm text-destructive mb-1">HTML 报告生成失败</div>
              <div className="text-xs text-muted-foreground mb-3 max-w-md">
                {htmlError}
              </div>
              <Button size="sm" variant="outline" onClick={requestHtml}>
                重试
              </Button>
            </div>
          ) : htmlReport ? (
            htmlMode === "preview" ? (
              // ★ 关键：sandbox="" 禁止所有 JS（CLAUDE.md §14 红线）
              <iframe
                srcDoc={htmlReport}
                sandbox=""
                referrerPolicy="no-referrer"
                title="研究报告（沙箱预览）"
                className="w-full h-full border-0"
              />
            ) : (
              // 代码视图：纯文本 / 准备让 Streamdown Shiki 高亮（轻量 fallback 是 plain <pre>）
              <div className="h-full overflow-auto bg-zinc-950 text-zinc-100">
                <pre className="p-4 text-xs leading-relaxed font-mono whitespace-pre-wrap break-words">
                  <code>{htmlReport}</code>
                </pre>
              </div>
            )
          ) : null}
        </TabsContent>
      </Tabs>

      {/* 全屏覆盖层 */}
      {fullscreen && (
        <div
          className="fixed inset-0 z-50 bg-background flex flex-col"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-card">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="size-4 text-primary shrink-0" />
              <span className="text-sm font-medium truncate">
                {session?.topic ?? "研究报告"}（全屏）
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleDownloadMd}
                disabled={!synthesis}
                title="下载 Markdown"
                className="h-7 px-2"
              >
                <Download className="size-3.5 mr-1" /> .md
              </Button>
              {htmlReport && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleDownloadHtml}
                  title="下载 HTML"
                  className="h-7 px-2"
                >
                  <Download className="size-3.5 mr-1" /> .html
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFullscreen(false)}
                title="退出全屏（ESC）"
                className="h-7 px-2"
                data-testid="fullscreen-close"
              >
                关闭
              </Button>
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-auto px-8 py-6">
            {tab === "html" && htmlReport ? (
              <iframe
                srcDoc={htmlReport}
                sandbox=""
                referrerPolicy="no-referrer"
                title="研究报告（沙箱预览·全屏）"
                className="w-full h-full border-0"
              />
            ) : synthesis ? (
              <div className="max-w-3xl mx-auto">
                <MarkdownRenderer content={synthesis} />
              </div>
            ) : (
              <div className="text-sm text-muted-foreground text-center">暂无内容</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
