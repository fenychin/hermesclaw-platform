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
  HtmlBarItem,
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

  // 2026-08-30 持久化修复：由「报告折叠卡片」恢复的会话（_restored=true）直接停在 HTML 页签，
  // 让用户一恢复就看到报告（用懒初始化实现，避免在 effect 内 setState 触发级联渲染）。
  const restored = session?._restored === true
  const [tab, setTab] = useState<"markdown" | "html">(restored ? "html" : "markdown")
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

  // HTML 渲染时需要聚合所有 found_sources 的 URL 列表（stage 3 累计）。
  // 2026-08-30 持久化修复：restoreFromReport 恢复的会话没有 foundSources，
  // 来源 URL 已存到 stream.sources，需一并聚合保证 HTML 报告含参考来源。
  const sourceUrls = useMemo(
    () => Array.from(new Set([
      ...(session?.stream?.foundSources?.map((s: SourceFoundEvent) => s.url) ?? []),
      ...(session?.stream?.sources ?? []),
    ])),
    [session?.stream?.foundSources, session?.stream?.sources],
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
      const htmlStr = buildHtmlFromSections(
        data.sections,
        data.kpiMetrics ?? [],
        data.topic ?? session?.topic ?? "",
        data.footnote,
      )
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

  // 切到 HTML tab 时若未生成则自动触发（在 tab 变更处理器内触发，避免 effect 内同步 setState）
  const handleTabChange = (value: string) => {
    setTab(value as "markdown" | "html")
    if (value === "html" && !htmlReport && !htmlLoading && !htmlError) {
      void requestHtml()
    }
  }

  // 2026-08-30 持久化修复：由「报告折叠卡片」恢复的会话（_restored=true），
  // 挂载后自动触发 HTML 生成，实现"点击卡片→重开报告"。
  // 页签已在 useState 懒初始化时设为 "html"，此处只触发生成（setTab 会触发级联渲染，故不在 effect 内做）。
  useEffect(() => {
    if (restored && !htmlReport && !htmlLoading && !htmlError) {
      // 延迟到宏任务再触发，避免在 effect 内同步 setState 触发级联渲染（react-hooks/set-state-in-effect）
      const timer = setTimeout(() => void requestHtml(), 0)
      return () => clearTimeout(timer)
    }
  }, [restored, htmlReport, htmlLoading, htmlError, requestHtml])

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
        onValueChange={handleTabChange}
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
// buildHtmlFromSections — 结构化 sections → 纯 CSS HTML 交互大屏
// （sandbox="" 禁止 JS：所有动画都用 CSS/SVG 实现）
// 2026-08-30 重构（ui-ux-pro-max skill）：
//   Phase 1 浅色纸感主题 + 4 层视觉层次（Hero 深色带 → KPI 行 → Tab 面板 → 页脚）
//   Phase 2 动态图表：甜甜圈 SVG 入场动画 + 柱条生长 + hover + reduced-motion
//   Phase 4 KPI 数字滚动（@property --n + counter；不支持时回退静态）
// ============================================================

/** KPI 值拆成「整数滚动部分 + 静态尾缀」（如 61.26% → 61 / ".26%"）。非数字前缀返回 null 表示不滚动。 */
function splitKpiForRoll(value: string): { target: number; rest: string } | null {
  const m = /^(\d{1,6})(.*)$/.exec(value.trim())
  if (!m) return null
  const target = Number.parseInt(m[1], 10)
  if (!Number.isFinite(target)) return null
  return { target, rest: m[2] }
}

/** 甜甜圈图（SVG）：把 barChart 复用为部分-整体占比，段 stroke-dasharray 入场生长。 */
function buildDonutChart(items: HtmlBarItem[], max = 6): string {
  const top = items.slice(0, max)
  const total = top.reduce((a, b) => a + b.value, 0) || 1
  const palette = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"]
  let cum = 0
  const segs = top
    .map((it, idx) => {
      const pct = Math.max(0, Math.min(100, (it.value / total) * 100))
      const dash = pct.toFixed(2)
      const seg = `<circle class="donut-seg" cx="21" cy="21" r="15.915" fill="none" stroke="${palette[idx % palette.length]}" stroke-width="4.6" stroke-dasharray="0 100" style="--dash:${dash};--gap:${(100 - pct).toFixed(2)};--cum:${cum.toFixed(2)}"><title>${esc(it.label)} · ${esc(it.display)}</title></circle>`
      cum += pct
      return seg
    })
    .join("")
  const lead = top[0]
  const center = lead
    ? `<text class="donut-center-val" x="21" y="20.5" text-anchor="middle">${esc(lead.display)}</text>
       <text class="donut-center-cap" x="21" y="26" text-anchor="middle">占比最高</text>`
    : ""
  const legend = top
    .map((it, idx) => {
      const pct = Math.max(0, Math.min(100, (it.value / total) * 100))
      return `<div class="legend-row">
          <span class="legend-dot" style="background:${palette[idx % palette.length]}"></span>
          <span class="legend-label">${esc(it.label)}</span>
          <span class="legend-val">${esc(it.display)}</span>
          <span class="legend-pct">${pct.toFixed(1)}%</span>
        </div>`
    })
    .join("")
  return `<div class="donut-wrap">
      <div class="donut">
        <svg class="donut-svg" viewBox="0 0 42 42" role="img" aria-label="占比图">
          ${segs}
          ${center}
        </svg>
      </div>
      <div class="donut-legend">${legend}</div>
    </div>`
}

/** 横向柱状图：柱条用 scaleX 生长（transform 抗锯齿），行间隔入。 */
function buildBarChart(items: HtmlBarItem[], max = 12): string {
  const rows = items
    .slice(0, max)
    .map(
      (b, i) => `<div class="bar-row" style="--i:${i}">
          <span class="bar-label">${esc(b.label)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${b.value}%"></div><span class="bar-value">${esc(b.display)}</span></div>
          <span class="bar-display">${esc(b.display)}</span>
        </div>`,
    )
    .join("")
  return `<div class="bar-chart">${rows}</div>`
}

/** Tab 内迷你指标卡（statCards） */
function buildStatCards(cards: KpiMetric[]): string {
  if (!cards.length) return ""
  return `<div class="mini-grid">${cards
    .map((c, i) => `
      <div class="mini-card ${c.sentiment}" style="--i:${i}">
        <span class="mini-label">${esc(c.label)}</span>
        <span class="mini-value">${esc(c.value)}</span>
        ${c.delta ? `<span class="mini-delta">${esc(c.delta)}</span>` : ""}
      </div>`)
    .join("")}
  </div>`
}

function buildHtmlFromSections(
  sections: HtmlSection[],
  kpiMetrics: KpiMetric[],
  topic: string,
  footnote?: string,
): string {
  const isDonut = (s: HtmlSection) => s.chartType === "donut"

  // Tab 机制（2026-08-31 修复）：radio 纯 CSS Tab 替代原 :target 方案。
  // 原方案依赖 URL fragment 导航 + :has()/:target 选择器，在 sandbox="" iframe
  // （blob URL / about:srcdoc）内点击导航无响应，表现为"除第一节外全部空白"。
  // radio 方案不依赖 fragment 与 JS，沙箱 iframe、srcDoc、下载后本地打开均可用，
  // 且每次切换面板 display:none→block 会重放入场动画，恢复交互动态效果。
  const tabInputs = sections
    .map(
      (_, i) =>
        `<input class="tab-state" type="radio" name="report-tabs" id="tab-${i}"${i === 0 ? " checked" : ""}>`,
    )
    .join("\n")
  const tabActiveCss = sections
    .map(
      (_, i) =>
        `#tab-${i}:checked ~ .nav .nav-item[for="tab-${i}"] { background:var(--primary); color:#fff; box-shadow:0 4px 14px -6px rgba(37,99,235,.6); }`,
    )
    .join("\n")
  const tabPanelCss = sections
    .map(
      (_, i) =>
        `#tab-${i}:checked ~ .panels .panel:nth-of-type(${i + 1}) { display:block; animation:fadeUp .35s ease both; }`,
    )
    .join("\n")
  const navItems = sections
    .map((s, i) => `<label class="nav-item" for="tab-${i}">${esc(s.title)}</label>`)
    .join("\n")

  // KPI 卡（grid 4 列 + 数字滚动）
  const kpiCards =
    kpiMetrics.length > 0
      ? `<section class="kpi-grid" aria-label="核心指标">${kpiMetrics
          .slice(0, 4)
          .map((k, i) => {
            const roll = splitKpiForRoll(k.value)
            const valueHtml = roll
              ? `<span class="roll" style="--target:${roll.target}"></span><span class="rest">${esc(roll.rest)}</span>`
              : `<span class="rest">${esc(k.value)}</span>`
            return `<div class="kpi-card ${k.sentiment}" style="--i:${i}">
              <span class="kpi-label">${esc(k.label)}</span>
              <div class="kpi-value">${valueHtml}</div>
              ${k.delta ? `<div class="kpi-delta">${esc(k.delta)}</div>` : ""}
            </div>`
          })
          .join("")}
      </section>`
      : ""

  // 各 Tab 面板
  const panels = sections
    .map((s, idx) => {
      const chartHtml =
        s.barChart && s.barChart.length > 0
          ? isDonut(s)
            ? buildDonutChart(s.barChart)
            : buildBarChart(s.barChart)
          : ""
      const tableHtml =
        s.table && s.table.length > 0
          ? s.table
              .map(
                (t) => `<table class="data-table">
              <thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
              <tbody>${t.rows
                .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
                .join("")}</tbody>
            </table>`,
              )
              .join("")
          : ""
      const bulletsHtml =
        s.bullets.length > 0
          ? `<ul class="bullets">${s.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`
          : ""
      return `
      <section class="panel" id="${esc(s.id)}">
        <div class="panel-head">
          <span class="panel-index">${String(idx + 1).padStart(2, "0")}</span>
          <span class="panel-title">${esc(s.title)}</span>
        </div>
        <p class="panel-summary">${esc(s.summary)}</p>
        ${buildStatCards(s.statCards ?? [])}
        ${bulletsHtml}
        ${chartHtml}
        ${tableHtml}
      </section>`
    })
    .join("\n")

  const footHtml = footnote
    ? `<footer class="foot">
        <div class="foot-line"></div>
        <p class="foot-text">${esc(footnote)}</p>
        <p class="foot-note">AI 深度研究 · 纯 CSS 渲染 · 生成于 ${new Date().toLocaleString("zh-CN")}</p>
      </footer>`
    : `<footer class="foot">
        <div class="foot-line"></div>
        <p class="foot-note">AI 深度研究 · 纯 CSS 渲染 · 生成于 ${new Date().toLocaleString("zh-CN")}</p>
      </footer>`

  // 设计规范（ui-ux-pro-max skill · 浅色纸感 + Financial Dashboard 配色，2026-08-30）
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(topic)}</title>
<style>
:root {
  --bg:#EEF2F8; --surface:#FFFFFF; --surface-2:#F8FAFC; --surface-3:#F1F5F9;
  --ink:#0F172A; --ink-2:#475569; --muted:#94A3B8; --line:#E5EAF2;
  --primary:#2563EB; --primary-deep:#1E40AF; --primary-soft:#EFF5FF;
  --accent:#F59E0B; --green:#10B981; --green-soft:#ECFDF5;
  --red:#EF4444; --red-soft:#FEF2F2; --amber:#F59E0B; --amber-soft:#FFFBEB;
  --chart-1:#2563EB; --chart-2:#10B981; --chart-3:#F59E0B; --chart-4:#EF4444; --chart-5:#8B5CF6; --chart-6:#06B6D4;
  --shadow:0 1px 2px rgba(15,23,42,.05), 0 12px 32px -16px rgba(15,23,42,.22);
  --radius:16px;
}
@property --n { syntax:"<integer>"; initial-value:0; inherits:false; }
* { box-sizing:border-box; margin:0; padding:0; }
html { -webkit-text-size-adjust:100%; scroll-behavior:smooth; }
body { font-family:"Fira Sans",-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--ink); line-height:1.6; padding:0 0 40px; }
a { color:inherit; }

/* ── Layer 1: Hero 深色带 ── */
.hero { background:linear-gradient(135deg,#0F172A 0%,#1E293B 55%,#1E3A8A 100%); color:#F8FAFC; padding:36px 32px 34px; }
.hero-inner { max-width:1180px; margin:0 auto; }
.hero-badge { display:inline-flex; align-items:center; gap:6px; font-size:12px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; color:#CBD5E1; background:rgba(255,255,255,.08); border:1px solid rgba(255,255,255,.14); padding:5px 12px; border-radius:999px; margin-bottom:14px; }
.hero-badge::before { content:""; width:6px; height:6px; border-radius:50%; background:var(--accent); }
.hero-title { font-size:30px; font-weight:750; line-height:1.25; letter-spacing:-.02em; max-width:760px; }
.hero-meta { display:flex; flex-wrap:wrap; gap:8px; margin-top:18px; }
.chip { font-size:12px; color:#E2E8F0; background:rgba(255,255,255,.08); border:1px solid rgba(255,255,255,.12); padding:5px 11px; border-radius:8px; }
.chip b { color:#fff; font-weight:650; }

/* ── 通用卡片容器 ── */
.container { max-width:1180px; margin:0 auto; padding:0 32px; }

/* ── Layer 2: KPI 行 ── */
.kpi-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:16px; margin:-22px auto 30px; }
.kpi-card { background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:18px 20px 16px; box-shadow:var(--shadow); position:relative; overflow:hidden; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 70ms); }
.kpi-card::after { content:""; position:absolute; top:0; left:0; width:100%; height:3px; background:var(--primary); }
.kpi-card.positive::after { background:var(--green); }
.kpi-card.negative::after { background:var(--red); }
.kpi-label { display:block; font-size:12px; color:var(--muted); font-weight:500; margin-bottom:8px; }
.kpi-value { display:flex; align-items:baseline; font-size:34px; font-weight:800; color:var(--ink); font-variant-numeric:tabular-nums; letter-spacing:-.02em; line-height:1; min-height:38px; }
.kpi-value .rest { font-size:inherit; }
.kpi-value .roll { counter-reset:n var(--n); animation:roll 1.3s cubic-bezier(.16,1,.3,1) both; animation-delay:calc(.2s + var(--i) * 90ms); }
.kpi-value .roll::before { content:counter(n); }
.kpi-delta { display:inline-block; font-size:11.5px; font-weight:600; margin-top:8px; padding:2px 8px; border-radius:6px; color:var(--ink-2); background:var(--surface-3); }
.kpi-card.positive .kpi-delta { color:var(--green); background:var(--green-soft); }
.kpi-card.negative .kpi-delta { color:var(--red); background:var(--red-soft); }

/* ── 入场动画 ── */
@keyframes fadeUp { from { opacity:0; transform:translateY(12px); } to { opacity:1; transform:translateY(0); } }
@keyframes roll { to { --n:var(--target); } }

/* ── Layer 3: Tab 导航（sticky，radio 纯 CSS Tab） ── */
.tab-state { display:none; }
.nav { position:sticky; top:0; z-index:5; display:flex; gap:6px; flex-wrap:wrap; background:rgba(255,255,255,.82); backdrop-filter:blur(10px); border:1px solid var(--line); border-radius:14px; padding:8px; margin:0 0 22px; box-shadow:var(--shadow); }
.nav-item { padding:9px 15px; border-radius:10px; color:var(--ink-2); font-size:13px; font-weight:550; transition:all .18s ease; border:1px solid transparent; cursor:pointer; user-select:none; }
.nav-item:hover { background:var(--surface-3); color:var(--ink); }
${tabActiveCss}

/* ── Layer 3: Tab 面板 ── */
.panel { display:none; background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:24px 26px; box-shadow:var(--shadow); }
${tabPanelCss}
.panel-head { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
.panel-index { font-size:12px; font-weight:800; color:var(--primary); background:var(--primary-soft); padding:3px 8px; border-radius:7px; letter-spacing:.04em; }
.panel-title { font-size:19px; font-weight:750; color:var(--ink); letter-spacing:-.01em; }
.panel-summary { font-size:14px; color:var(--ink-2); margin-bottom:16px; }

/* 迷你指标卡（statCards） */
.mini-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin:4px 0 16px; }
.mini-card { background:var(--surface-2); border:1px solid var(--line); border-radius:12px; padding:12px 14px; display:flex; flex-direction:column; gap:2px; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 60ms); }
.mini-label { font-size:11px; color:var(--muted); font-weight:500; }
.mini-value { font-size:22px; font-weight:750; color:var(--ink); font-variant-numeric:tabular-nums; }
.mini-delta { font-size:11px; font-weight:600; color:var(--green); }
.mini-card.negative .mini-delta { color:var(--red); }

/* 要点 */
.bullets { list-style:none; margin:0 0 16px; }
.bullets li { font-size:13.5px; color:var(--ink-2); padding:7px 0 7px 24px; position:relative; }
.bullets li::before { content:""; position:absolute; left:4px; top:14px; width:8px; height:8px; border-radius:3px; background:var(--primary); }
.bullets li::after { content:""; position:absolute; left:0; right:0; bottom:0; height:1px; background:var(--line); }

/* ── 图表：甜甜圈 ── */
.donut-wrap { display:grid; grid-template-columns:minmax(180px,240px) 1fr; gap:22px; align-items:center; margin:8px 0 16px; }
.donut { display:flex; justify-content:center; }
.donut-svg { width:100%; max-width:200px; height:auto; }
.donut-seg { stroke-dasharray:0 100; stroke-dashoffset:calc(25 - var(--cum)); transform-origin:center; animation:growDonut 1.1s cubic-bezier(.16,1,.3,1) both; animation-delay:.2s; }
.donut-center-val { font-size:7px; font-weight:800; fill:var(--ink); }
.donut-center-cap { font-size:2.8px; fill:var(--muted); }
.donut-legend { display:flex; flex-direction:column; gap:9px; }
.legend-row { display:flex; align-items:center; gap:9px; font-size:12.5px; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 50ms); }
.legend-row:nth-child(1){--i:0}.legend-row:nth-child(2){--i:1}.legend-row:nth-child(3){--i:2}.legend-row:nth-child(4){--i:3}.legend-row:nth-child(5){--i:4}.legend-row:nth-child(6){--i:5}
.legend-dot { width:10px; height:10px; border-radius:3px; flex:none; }
.legend-label { color:var(--ink-2); flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.legend-val { color:var(--ink); font-weight:650; font-variant-numeric:tabular-nums; }
.legend-pct { color:var(--muted); width:48px; text-align:right; font-variant-numeric:tabular-nums; }
@keyframes growDonut { from { stroke-dasharray:0 100; } to { stroke-dasharray:var(--dash) var(--gap); } }

/* ── 图表：柱状 ── */
.bar-chart { margin:8px 0 6px; }
.bar-row { display:flex; align-items:center; gap:14px; margin:11px 0; font-size:13px; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 55ms); }
.bar-label { width:110px; color:var(--ink-2); text-align:right; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:none; font-weight:550; }
.bar-track { flex:1; background:var(--surface-3); border-radius:8px; height:18px; overflow:hidden; position:relative; }
.bar-fill { display:block; height:100%; background:linear-gradient(90deg,var(--primary),var(--primary-deep)); border-radius:8px; transform-origin:left; transform:scaleX(0); animation:growBar .9s cubic-bezier(.16,1,.3,1) both; animation-delay:calc(.15s + var(--i) * 60ms); }
.bar-value { position:absolute; right:8px; top:50%; transform:translateY(-50%); font-size:10.5px; font-weight:700; color:#fff; text-shadow:0 1px 2px rgba(0,0,0,.35); }
.bar-row:hover .bar-fill { filter:brightness(1.08); }
.bar-display { width:74px; color:var(--ink); font-weight:650; font-variant-numeric:tabular-nums; flex:none; }
@keyframes growBar { from { transform:scaleX(0); } to { transform:scaleX(1); } }

/* ── 数据表 ── */
.data-table { width:100%; border-collapse:collapse; margin:12px 0 4px; font-size:13px; }
.data-table th, .data-table td { border:1px solid var(--line); padding:10px 13px; text-align:left; }
.data-table th { background:var(--surface-3); color:var(--ink); font-weight:650; }
.data-table td { color:var(--ink-2); }
.data-table tbody tr:nth-child(even) { background:var(--surface-2); }
.data-table tbody tr:hover { background:var(--primary-soft); }

/* ── Layer 4: 页脚 ── */
.foot { max-width:1180px; margin:26px auto 0; padding:0 32px; }
.foot-line { height:1px; background:var(--line); margin-bottom:14px; }
.foot-text { font-size:12px; color:var(--muted); margin-bottom:6px; }
.foot-note { font-size:11px; color:var(--muted); }

/* ── reduced-motion（无障碍） ── */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration:.001s !important; animation-delay:0ms !important; transition-duration:.001s !important; }
  .kpi-value .roll, .bar-fill, .donut-seg { animation:none !important; }
  /* 修复（2026-08-30）：关闭动画时 --n 停在初始值 0，counter 显示 0，
     与 .rest 拼成 "0.6 GWh" 而非 "336.6 GWh"。低动效用户应直接看到最终整数。 */
  .kpi-value .roll { counter-reset:n var(--target); }
}

/* ── 响应式 ── */
@media (max-width:820px) {
  .kpi-grid { grid-template-columns:repeat(2,1fr); }
  .donut-wrap { grid-template-columns:1fr; }
  .hero-title { font-size:24px; }
  .container, .foot { padding:0 20px; }
  .body { padding:0; }
}
</style>
</head>
<body>
<header class="hero">
  <div class="hero-inner">
    <span class="hero-badge">AI 深度研究</span>
    <h1 class="hero-title">${esc(topic)}</h1>
    <div class="hero-meta">
      <span class="chip">📚 <b>${sections.length}</b> 个章节</span>
      <span class="chip">🗓 ${new Date().toLocaleDateString("zh-CN", { year:"numeric", month:"long", day:"numeric" })}</span>
      <span class="chip">⚡ 纯 CSS 渲染</span>
    </div>
  </div>
</header>
<div class="container">
  ${kpiCards}
  ${tabInputs}
  <nav class="nav">${navItems}</nav>
  <div class="panels">${panels}</div>
</div>
${footHtml}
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
