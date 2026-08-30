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

import { useEffect, useMemo, useState, useCallback, useRef } from "react"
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
  CheckCircle2,
} from "lucide-react"
import { toast } from "sonner"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { fetchWithWorkspace } from "@/lib/api-client"
import type {
  RenderHtmlResponse,
  SourceFoundEvent,
  HtmlSection,
  KpiMetric,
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
  // HTML 生成滚动过程展示（模拟阶段序列，让用户看到"正在生成"而非静态 spinner）
  const [htmlGenStageIdx, setHtmlGenStageIdx] = useState(0)
  const htmlGenTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 用 blob URL 渲染 HTML 报告（规避 srcDoc 拒绝连接 edge case），卸载时 revoke
  const [htmlBlobUrl, setHtmlBlobUrl] = useState<string | null>(null)
  const HTML_GEN_STAGES = [
    "提取报告核心指标（KPI 卡片）…",
    "构建 5 个数据 Tab 结构…",
    "生成纯 CSS 图表与可视化…",
    "组装来源列表与样式…",
  ]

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
    // 启动"生成过程"滚动展示：定时推进阶段序列，让用户看到正在生成而非静态等待
    setHtmlGenStageIdx(0)
    if (htmlGenTimerRef.current) clearInterval(htmlGenTimerRef.current)
    htmlGenTimerRef.current = setInterval(() => {
      setHtmlGenStageIdx((idx) => Math.min(idx + 1, HTML_GEN_STAGES.length - 1))
    }, 4000)
    try {
      const res = await fetchWithWorkspace("/api/search/research/render-html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          synthesis,
          topic: session?.topic ?? "",
          sourceUrls,
          ...(session?.model ? { model: session.model } : {}),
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
      // 成功：停止滚动生成展示
      if (htmlGenTimerRef.current) { clearInterval(htmlGenTimerRef.current); htmlGenTimerRef.current = null }
      // 结构化 sections → 前端模板组装成漂亮 HTML（ui-ux-pro-max 设计规范）
      const htmlStr = buildHtmlFromSections(data.sections, data.kpiMetrics ?? [], data.topic ?? session?.topic ?? "")
      setHtmlReport({
        html: htmlStr,
        kpiMetrics: data.kpiMetrics ?? [],
      })
      // 用 blob URL 渲染（规避 srcDoc 在部分浏览器/沙箱的"拒绝连接" edge case）
      if (typeof URL !== "undefined" && htmlStr.startsWith("<!DOCTYPE")) {
        const url = URL.createObjectURL(new Blob([htmlStr], { type: "text/html" }))
        setHtmlBlobUrl(url)
      }
      // 警告透传
      if (data.warnings.length > 0) {
        toast.warning("HTML 报告含警告", {
          description: data.warnings.slice(0, 2).join("；"),
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (htmlGenTimerRef.current) { clearInterval(htmlGenTimerRef.current); htmlGenTimerRef.current = null }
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

  // 卸载时 revoke blob URL（防内存泄漏）
  useEffect(() => {
    return () => {
      if (htmlBlobUrl) URL.revokeObjectURL(htmlBlobUrl)
    }
  }, [htmlBlobUrl])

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
          // 修复（2026-08-30）：overflow-auto 让 iframe 内部正常滚动，避免 HTML 被截断
          className="flex-1 min-h-0 overflow-auto m-0"
        >
          {htmlLoading ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[300px] px-8">
              <Loader2 className="size-7 text-primary animate-spin mb-4" />
              <div className="text-sm font-medium text-foreground mb-3">
                AI 助手正在生成 HTML 报告…
              </div>
              {/* 滚动生成过程（阶段序列，自动推进） */}
              <div className="w-full max-w-sm space-y-2">
                {HTML_GEN_STAGES.map((stageText, idx) => (
                  <div
                    key={stageText}
                    className={cn(
                      "flex items-start gap-2 text-xs px-3 py-2 rounded-md border transition-colors",
                      idx < htmlGenStageIdx
                        ? "bg-success/10 border-success/30 text-success"
                        : idx === htmlGenStageIdx
                        ? "bg-primary/10 border-primary/40 text-foreground"
                        : "bg-muted/40 border-border/40 text-muted-foreground/60",
                    )}
                  >
                    {idx < htmlGenStageIdx ? (
                      <CheckCircle2 className="size-3.5 shrink-0 mt-0.5" />
                    ) : idx === htmlGenStageIdx ? (
                      <Loader2 className="size-3.5 shrink-0 mt-0.5 animate-spin text-primary" />
                    ) : (
                      <span className="size-3.5 rounded-full border border-current shrink-0 mt-0.5" />
                    )}
                    <span className="line-clamp-1">{stageText}</span>
                  </div>
                ))}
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
              // 用 blob URL（htmlBlobUrl）优先渲染，规避 srcDoc 在部分浏览器/沙箱的"拒绝连接"问题；
              // blob URL 不可用时回退 srcDoc。
              <iframe
                key={`html-${htmlBlobUrl ? "blob" : htmlReport.length}`}
                src={htmlBlobUrl ?? undefined}
                srcDoc={htmlBlobUrl ? undefined : htmlReport}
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
                src={htmlBlobUrl ?? undefined}
                srcDoc={htmlBlobUrl ? undefined : htmlReport}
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

// ============================================================
// buildHtmlFromSections — 结构化 sections → 漂亮 HTML 交互大屏
// （纯 CSS：KPI 卡 + Tab :target 切换 + 柱状条渐变 + 表格 + sandbox 安全）
// 依据 ui-ux-pro-max 设计规范（2026-08-30）：卡片式布局 + 蓝紫渐变主色 + 大字号 KPI
// ============================================================

function buildHtmlFromSections(
  sections: HtmlSection[],
  kpiMetrics: KpiMetric[],
  topic: string,
): string {
  // 顶层导航（Tab 切换用 CSS :target，无 JS）
  const navItems = sections
    .map((s) => `<a class="nav-item" href="#${esc(s.id)}" id="nav-${esc(s.id)}">${esc(s.title)}</a>`)
    .join("\n")

  // KPI 卡（grid 4 列）
  const kpiCards = kpiMetrics.length > 0
    ? `<div class="kpi-grid">${kpiMetrics.slice(0, 4).map((k) => `
        <div class="kpi-card ${k.sentiment}">
          <div class="kpi-label">${esc(k.label)}</div>
          <div class="kpi-value">${esc(k.value)}</div>
          ${k.delta ? `<div class="kpi-delta">${esc(k.delta)}</div>` : ""}
        </div>`).join("")}
      </div>`
    : ""

  // 各 Tab 面板
  const panels = sections.map((s) => {
    const barHtml = s.barChart && s.barChart.length > 0
      ? `<div class="bar-chart">${s.barChart.map((b) => `
          <div class="bar-row">
            <span class="bar-label">${esc(b.label)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${b.value}%"></div></div>
            <span class="bar-display">${esc(b.display)}</span>
          </div>`).join("")}
        </div>`
      : ""
    const tableHtml = s.table && s.table.length > 0
      ? s.table.map((t) => `
          <table class="data-table">
            <thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
            <tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>
          </table>`).join("")
      : ""
    const bulletsHtml = s.bullets.length > 0
      ? `<ul class="bullets">${s.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`
      : ""
    return `
      <section class="panel" id="${esc(s.id)}">
        <div class="panel-head"><span class="panel-title">${esc(s.title)}</span></div>
        <p class="panel-summary">${esc(s.summary)}</p>
        ${bulletsHtml}
        ${barHtml}
        ${tableHtml}
      </section>`
  }).join("\n")

  // 设计规范（ui-ux-pro-max skill · Data-Dense Dashboard 深色 + Financial Dashboard 配色，2026-08-30）
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(topic)}</title>
<style>
:root {
  --bg: #020617; --card: #0E1223; --card2: #131A2E; --fg: #F8FAFC;
  --muted: #94A3B8; --muted-bg: #1A1E2F; --border: #334155;
  --primary: #3B82F6; --primary-deep: #1E40AF; --accent: #F59E0B;
  --green: #22C55E; --red: #EF4444;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: "Fira Sans", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--fg); padding: 28px; line-height: 1.5; }
.h-title { font-size: 24px; font-weight: 700; margin-bottom: 6px; color: var(--fg); letter-spacing: -0.01em; }
.h-sub { font-size: 12px; color: var(--muted); margin-bottom: 22px; }
/* KPI 卡 */
.kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 22px; }
.kpi-card { background: linear-gradient(160deg, var(--card), var(--card2)); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; position: relative; overflow: hidden; }
.kpi-card::before { content: ""; position: absolute; top: 0; left: 0; width: 100%; height: 3px; background: var(--primary); }
.kpi-card.positive::before { background: var(--green); }
.kpi-card.negative::before { background: var(--red); }
.kpi-label { font-size: 12px; color: var(--muted); margin-bottom: 8px; }
.kpi-value { font-size: 30px; font-weight: 700; color: var(--fg); font-variant-numeric: tabular-nums; }
.kpi-delta { font-size: 11px; margin-top: 6px; color: var(--muted); }
/* Tab 导航 */
.nav { position: sticky; top: 0; z-index: 2; display: flex; gap: 6px; background: var(--card); padding: 10px; border: 1px solid var(--border); border-radius: 12px; margin-bottom: 20px; }
.nav-item { padding: 8px 14px; border-radius: 8px; color: var(--muted); font-size: 13px; font-weight: 500; text-decoration: none; transition: all 0.18s ease; cursor: pointer; border: 1px solid transparent; }
.nav-item:hover { background: var(--muted-bg); color: var(--fg); }
.nav-item:target, .nav-item.active { background: var(--primary-deep); color: #fff; border-color: var(--primary); }
/* Tab 面板（CSS :target 切换） */
.panel { display: none; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px; }
.panel:target { display: block; }
.panel:target ~ .panel { display: none; }
.panel:first-of-type { display: block; }
.panel:target:first-of-type { display: block; }
.panel:first-of-type:has(~ .panel:target) { display: none; }
.panel-title { font-size: 17px; font-weight: 700; color: var(--fg); margin-bottom: 8px; }
.panel-summary { font-size: 13px; color: var(--muted); margin-bottom: 14px; }
/* 要点 */
.bullets { list-style: none; margin-bottom: 10px; }
.bullets li { font-size: 13px; color: #CBD5E1; padding: 6px 0 6px 22px; position: relative; }
.bullets li::before { content: ""; position: absolute; left: 4px; top: 13px; width: 7px; height: 7px; border-radius: 2px; background: var(--primary); }
/* 柱状图（skill 规范：值标签可见、区分色、降序） */
.bar-chart { margin: 14px 0; }
.bar-row { display: flex; align-items: center; gap: 12px; margin: 9px 0; font-size: 12px; }
.bar-label { width: 100px; color: #CBD5E1; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar-track { flex: 1; background: var(--muted-bg); border-radius: 6px; height: 16px; overflow: hidden; }
.bar-fill { height: 100%; background: linear-gradient(90deg, var(--primary), var(--primary-deep)); border-radius: 6px; transition: width 0.3s ease; }
.bar-display { width: 76px; color: var(--muted); font-variant-numeric: tabular-nums; }
/* 数据表 */
.data-table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
.data-table th, .data-table td { border: 1px solid var(--border); padding: 9px 12px; text-align: left; }
.data-table th { background: var(--card2); color: var(--fg); font-weight: 600; }
.data-table td { color: #CBD5E1; }
.data-table tbody tr:hover { background: var(--muted-bg); }
@media (max-width: 640px) { .kpi-grid { grid-template-columns: repeat(2, 1fr); } .nav { flex-wrap: wrap; } }
</style>
</head>
<body>
<div class="h-title">${esc(topic)}</div>
<div class="h-sub">AI 深度研究 · 生成于 ${new Date().toLocaleString("zh-CN")}</div>
${kpiCards}
<nav class="nav">${navItems}</nav>
${panels}
</body>
</html>`
}

// HTML 转义（防注入，sandbox iframe 仍应清理）
function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}
