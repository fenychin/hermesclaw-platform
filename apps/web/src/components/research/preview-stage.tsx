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
import { startAndPollRenderHtml } from "@/lib/research/render-html-poll"
import type {
  SourceFoundEvent,
  HtmlSection,
  KpiMetric,
  HtmlBarItem,
  HtmlTimelineItem,
  HtmlHeatmap,
  HtmlRadar,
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

/** HTML 生成滚动过程展示的阶段序列（模块级常量，稳定引用） */
const HTML_GEN_STAGES = [
  "提取报告核心指标（KPI 卡片）…",
  "构建 5 个数据 Tab 结构…",
  "生成纯 CSS 图表与可视化…",
  "组装来源列表与样式…",
]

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
  // 2026-09-01 异步轮询：组件卸载时中止在途轮询，防孤儿定时器与卸载后 setState
  const htmlRequestAbortRef = useRef<AbortController | null>(null)
  // 用 blob URL 渲染 HTML 报告（规避 srcDoc 拒绝连接 edge case），卸载时 revoke
  const [htmlBlobUrl, setHtmlBlobUrl] = useState<string | null>(null)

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

  // ─── HTML 自动渲染触发（2026-09-01 改为异步 Job + 短轮询） ─────────────────
  // 根因：原实现单次 fetch 挂起 150~300s 等 LLM 生成，中间代理读超时掐连接 →
  // "Failed to fetch"。现 POST 立即返回，后台生成 + 每 3s 轮询，滚动阶段展示保持不变。
  // （topic/model 先解构为局部常量：React Compiler 要求推断依赖与手动依赖严格一致）
  const sessionTopic = session?.topic ?? ""
  const sessionModel = session?.model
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
    const stopStageTimer = () => {
      if (htmlGenTimerRef.current) { clearInterval(htmlGenTimerRef.current); htmlGenTimerRef.current = null }
    }
    htmlRequestAbortRef.current = new AbortController()
    const abortController = htmlRequestAbortRef.current
    try {
      const data = await startAndPollRenderHtml(
        {
          synthesis,
          topic: sessionTopic,
          sourceUrls,
          ...(sessionModel ? { model: sessionModel } : {}),
        },
        {
          // 注入 fetchWithWorkspace 保留 x-workspace-id header（多租户上下文）
          fetcher: fetchWithWorkspace as typeof fetch,
          signal: abortController.signal,
        },
      )
      stopStageTimer()
      // 结构化 sections → 前端模板组装成漂亮 HTML（ui-ux-pro-max 设计规范）
      // 2026-09-04 修复：补传第 5 参 sourceUrls——原先漏传导致「信息来源」Tab 永不渲染
      const htmlStr = buildHtmlFromSections(
        data.sections,
        data.kpiMetrics ?? [],
        data.topic ?? sessionTopic,
        data.footnote,
        sourceUrls,
        { reportTitle: data.reportTitle, executiveSummary: data.executiveSummary },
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
      stopStageTimer()
      const msg = err instanceof Error ? err.message : String(err)
      if (msg === "已取消") return // 组件卸载触发的中止：静默
      setHtmlError(msg)
      toast.error("HTML 报告生成失败", { description: msg })
    }
  }, [synthesis, sourceUrls, htmlReport, htmlLoading, setHtmlLoading, setHtmlReport, setHtmlError, sessionTopic, sessionModel])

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

  // 卸载时 revoke blob URL（防内存泄漏）+ 中止在途 HTML 轮询
  useEffect(() => {
    return () => {
      if (htmlBlobUrl) URL.revokeObjectURL(htmlBlobUrl)
      htmlRequestAbortRef.current?.abort()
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

  // ─── 渲染主体：tab + 工具栏 + 内容 ──────────────────────────
  return (
    <div className="flex flex-col h-full">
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
              <div className="h-full overflow-auto bg-background text-foreground">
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
// 2026-09-01 暖纸编辑风改版（huashu-design skill）：
//   Warm Editorial 配色（奶油纸 + 陶土橙 + 暖近黑）、serif×sans 混排、
//   text-wrap:balance/pretty 排印税、去 AI slop 签名（左 border/顶部色条）、
//   bullets+图表图文并排两栏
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

/** 事件类型 → 配色（flat，无渐变） */
const TIMELINE_TYPE_COLOR: Record<HtmlTimelineItem["type"], string> = {
  milestone: "var(--primary)",
  regulation: "var(--accent)",
  risk: "var(--red)",
  default: "var(--green)",
}
const TIMELINE_TYPE_LABEL: Record<HtmlTimelineItem["type"], string> = {
  milestone: "里程碑",
  regulation: "监管",
  risk: "风险",
  default: "事件",
}

/** 时间轴：垂直线 + 彩色节点 + 日期分栏，入场错峰。 */
function buildTimeline(items: HtmlTimelineItem[]): string {
  const nodes = items
    .map((it, i) => {
      const color = TIMELINE_TYPE_COLOR[it.type] ?? TIMELINE_TYPE_COLOR.default
      const label = TIMELINE_TYPE_LABEL[it.type] ?? TIMELINE_TYPE_LABEL.default
      return `<div class="tl-item" style="--i:${i};--tc:${color}">
          <div class="tl-marker">
            <span class="tl-dot"></span>
            <span class="tl-date">${esc(it.date)}</span>
          </div>
          <div class="tl-card">
            <span class="tl-tag" style="color:${color};border-color:${color}">${esc(label)}</span>
            <h4 class="tl-title">${esc(it.title)}</h4>
            <p class="tl-desc">${esc(it.description)}</p>
          </div>
        </div>`
    })
    .join("")
  return `<div class="tl" role="list" aria-label="时间轴">${nodes}</div>`
}

/** 热力图色阶 bucket（flat 5 档，无渐变） */
const HEAT_SCALE_UP = ["var(--heat-up-0)", "var(--heat-up-1)", "var(--heat-up-2)", "var(--heat-up-3)", "var(--heat-up-4)"]
const HEAT_SCALE_DOWN = ["var(--heat-down-0)", "var(--heat-down-1)", "var(--heat-down-2)", "var(--heat-down-3)", "var(--heat-down-4)"]

/** 热力图：rows × columns 强度矩阵，单元格按值 flat 着色。 */
function buildHeatmap(hm: HtmlHeatmap): string {
  const scale = hm.higherIsBetter ? HEAT_SCALE_UP : HEAT_SCALE_DOWN
  const level = (v: number) => {
    const c = Math.max(0, Math.min(100, v))
    return scale[Math.min(scale.length - 1, Math.floor((c / 100) * scale.length))] ?? scale[0]
  }
  const head = `<tr><th class="hm-corner"></th>${hm.columns.map((c) => `<th class="hm-col">${esc(c)}</th>`).join("")}</tr>`
  const rows = hm.rows
    .map((r, ri) => {
      const cells = hm.columns
        .map((c, ci) => {
          const v = hm.data?.[ri]?.[ci] ?? 0
          return `<td class="hm-cell" style="background:${level(v)}" title="${esc(r)} · ${esc(c)}">${v}</td>`
        })
        .join("")
      return `<tr><th class="hm-row">${esc(r)}</th>${cells}</tr>`
    })
    .join("")
  return `<div class="hm">
    <table class="hm-table"><thead>${head}</thead><tbody>${rows}</tbody></table>
    <p class="hm-caption">色阶 · ${hm.higherIsBetter ? "数值越高越深" : "数值越低越深"}</p>
  </div>`
}

/** 雷达图（SVG）：3-8 维能力评分对比，入场从中心放大。 */
function buildRadar(rd: HtmlRadar, maxAxes = 8): string {
  const axes = rd.axes.slice(0, maxAxes)
  const n = axes.length
  if (n < 3) return ""
  const cx = 110
  const cy = 104
  const R = 68
  const angle = (i: number) => ((-90 + (360 / n) * i) * Math.PI) / 180
  const pt = (i: number, r: number) => `${(cx + r * Math.cos(angle(i))).toFixed(2)},${(cy + r * Math.sin(angle(i))).toFixed(2)}`
  const poly = (f: number) => axes.map((_, i) => pt(i, R * f)).join(" ")
  const rings = [0.25, 0.5, 0.75, 1]
    .map((f) => `<polygon class="radar-ring" points="${poly(f)}" />`)
    .join("")
  const axisLines = axes
    .map((_, i) => `<line class="radar-axis" x1="${cx}" y1="${cy}" x2="${pt(i, R).split(",")[0]}" y2="${pt(i, R).split(",")[1]}" />`)
    .join("")
  const dataPoly = `<polygon class="radar-poly" points="${axes.map((a, i) => pt(i, (R * a.value) / 100)).join(" ")}" />`
  const dots = axes
    .map((a, i) => {
      const [x, y] = pt(i, (R * a.value) / 100).split(",")
      return `<circle class="radar-dot" cx="${x}" cy="${y}" r="2.6" />`
    })
    .join("")
  const labels = axes
    .map((a, i) => {
      const [x, y] = pt(i, R + 18).split(",")
      return `<text class="radar-label" x="${x}" y="${y}" text-anchor="middle">${esc(a.axis)}</text>`
    })
    .join("")
  const valueLabels = axes
    .map((a, i) => {
      const [x, y] = pt(i, (R * a.value) / 100).split(",")
      return `<text class="radar-val" x="${x}" y="${y}" text-anchor="middle">${a.value}</text>`
    })
    .join("")
  return `<div class="radar-wrap">
    <div class="radar">
      <svg class="radar-svg" viewBox="0 0 220 208" role="img" aria-label="${esc(rd.name)} 能力雷达">
        ${rings}
        ${axisLines}
        <g class="radar-data">${dataPoly}${dots}${valueLabels}</g>
        ${labels}
      </svg>
    </div>
    <div class="radar-caption"><span class="radar-name">${esc(rd.name)}</span> · 综合能力评分</div>
  </div>`
}

/** 按 chartType 分发图表渲染（bar/donut/timeline/heatmap/radar）。 */
function buildSectionChart(s: HtmlSection): string {
  // 2026-09-01 第二轮修复：chartType 声明与实际数据可能不一致
  // （LLM 声明错位 / 漏填被 normalize 回退成 bar / 声明类型的数据被 normalize 丢弃），
  // 严格按声明分发会让已存在的图表数据永远不渲染。
  // 自适应：声明类型命中且有数据则渲染；否则按 timeline > heatmap > radar > barChart
  // 回退到首个有数据的图表——宁可渲染一张"类型标注不符"的图，也不让数据白拿。
  const byType = (): string => {
    switch (s.chartType) {
      case "donut":
        return s.barChart && s.barChart.length > 0 ? buildDonutChart(s.barChart) : ""
      case "timeline":
        return s.timeline && s.timeline.length > 0 ? buildTimeline(s.timeline) : ""
      case "heatmap":
        return s.heatmap ? buildHeatmap(s.heatmap) : ""
      case "radar":
        return s.radar ? buildRadar(s.radar) : ""
      case "bar":
      default:
        return s.barChart && s.barChart.length > 0 ? buildBarChart(s.barChart) : ""
    }
  }
  const declared = byType()
  if (declared) return declared
  if (s.timeline && s.timeline.length > 0) return buildTimeline(s.timeline)
  if (s.heatmap) return buildHeatmap(s.heatmap)
  if (s.radar) return buildRadar(s.radar)
  if (s.barChart && s.barChart.length > 0) {
    return s.chartType === "donut" ? buildDonutChart(s.barChart) : buildBarChart(s.barChart)
  }
  return ""
}

// ─── 信息来源分层（2026-09-02 信息源扩展） ─────────────────────────────────
// 分类按域名判定，与检索层 [论文]/[监管一手]/[社区] 前缀的站点集合一致；
// 编号沿用 sourceUrls 原始顺序 = render-html user prompt 来源清单编号，正文 [n] 引用可对齐。
type SourceTier = "paper" | "regulatory" | "community" | "web"

const SOURCE_TIER_META: Record<SourceTier, { label: string; badgeCls: string }> = {
  paper: { label: "论文", badgeCls: "src-badge-paper" },
  regulatory: { label: "监管一手", badgeCls: "src-badge-reg" },
  community: { label: "社区", badgeCls: "src-badge-comm" },
  web: { label: "网络", badgeCls: "src-badge-web" },
}

const SOURCE_TIER_ORDER: SourceTier[] = ["paper", "regulatory", "community", "web"]

function classifySourceByUrl(url: string): SourceTier {
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (/(^|\.)(arxiv\.org|semanticscholar\.org|openalex\.org|doi\.org)$/.test(host)) return "paper"
    if (/(^|\.)(sec\.gov|federalregister\.gov)$/.test(host)) return "regulatory"
    if (/(^|\.)news\.ycombinator\.com$/.test(host)) return "community"
  } catch {
    // 非法 URL 归入 web 层
  }
  return "web"
}

function buildSourceDisplay(url: string): string {
  try {
    const u = new URL(url)
    const text = `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`
    return text.length > 72 ? `${text.slice(0, 69)}…` : text
  } catch {
    return url.length > 72 ? `${url.slice(0, 69)}…` : url
  }
}

function buildSourcesGroupsHtml(sourceList: string[]): string {
  const grouped = new Map<SourceTier, Array<{ n: number; url: string }>>()
  sourceList.forEach((url, idx) => {
    const tier = classifySourceByUrl(url)
    const bucket = grouped.get(tier) ?? []
    bucket.push({ n: idx + 1, url })
    grouped.set(tier, bucket)
  })
  return SOURCE_TIER_ORDER.filter((t) => (grouped.get(t)?.length ?? 0) > 0)
    .map((t) => {
      const meta = SOURCE_TIER_META[t]
      const items = grouped.get(t) ?? []
      const itemsHtml = items
        .map(
          (it) => `<li class="src-item">
              <span class="src-num">[${it.n}]</span>
              <span class="src-badge ${meta.badgeCls}">${meta.label}</span>
              <a class="src-link" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" title="${esc(it.url)}">${esc(buildSourceDisplay(it.url))}</a>
            </li>`,
        )
        .join("")
      return `<div class="src-group">
            <div class="src-head"><span class="src-badge ${meta.badgeCls}">${meta.label}</span><span class="src-count">${items.length} 条</span></div>
            <ul class="src-list">${itemsHtml}</ul>
          </div>`
    })
    .join("")
}

export function buildHtmlFromSections(
  rawSections: HtmlSection[],
  rawKpiMetrics: KpiMetric[],
  topic: string,
  footnote?: string,
  sourceUrls?: string[],
  meta?: { reportTitle?: string; executiveSummary?: string },
): string {
  // 2026-09-01 'map' 崩溃防御：输入形状兜底——任何一跳的载荷异常（旧缓存行/新旧模块错位）
  // 都降级为空面板渲染，绝不抛 "Cannot read properties of undefined (reading 'map')"。
  const sections: HtmlSection[] = Array.isArray(rawSections) ? rawSections : []
  const kpiMetrics: KpiMetric[] = Array.isArray(rawKpiMetrics) ? rawKpiMetrics : []
  // 2026-09-04 报告级标题与执行摘要：标题缺失/为空时回退 topic（旧行为），保证向后兼容
  const reportTitleText = (meta?.reportTitle ?? "").trim() || topic
  const execSummaryText = (meta?.executiveSummary ?? "").trim()
  // 2026-09-02 信息源扩展：信息来源章节由前端基于真实检索记录确定性渲染（零 LLM 参与），
  // 编号沿用 sourceUrls 原始顺序 = render-html user prompt 来源清单编号 → 正文 [n] 引用可对齐。
  const sourceList: string[] = Array.isArray(sourceUrls) ? sourceUrls : []
  const hasSourcesTab = sourceList.length > 0
  // Tab 机制（2026-08-31 修复）：radio 纯 CSS Tab 替代原 :target 方案。
  // 原方案依赖 URL fragment 导航 + :has()/:target 选择器，在 sandbox="" iframe
  // （blob URL / about:srcdoc）内点击导航无响应，表现为"除第一节外全部空白"。
  // radio 方案不依赖 fragment 与 JS，沙箱 iframe、srcDoc、下载后本地打开均可用，
  // 且每次切换面板 display:none→block 会重放入场动画，恢复交互动态效果。
  // 信息来源 Tab 追加为最后一个 Tab（radio Tab 机制天然支持任意面板数）
  const sourcesTabIndex = sections.length
  const tabTotal = sections.length + (hasSourcesTab ? 1 : 0)
  const tabInputs = [
    ...sections.map(
      (_, i) =>
        `<input class="tab-state" type="radio" name="report-tabs" id="tab-${i}"${i === 0 ? " checked" : ""}>`,
    ),
    ...(hasSourcesTab
      ? [`<input class="tab-state" type="radio" name="report-tabs" id="tab-${sourcesTabIndex}">`]
      : []),
  ].join("\n")
  const tabActiveCss = Array.from({ length: tabTotal }, (_, i) =>
    `#tab-${i}:checked ~ .nav .nav-item[for="tab-${i}"] { background:var(--primary); color:#FDFBF7; box-shadow:0 4px 14px -6px rgba(154,74,47,.55); }`,
  ).join("\n")
  const tabPanelCss = Array.from({ length: tabTotal }, (_, i) =>
    `#tab-${i}:checked ~ .panels .panel:nth-of-type(${i + 1}) { display:block; animation:fadeUp .35s ease both; }`,
  ).join("\n")
  const navItems = [
    ...sections.map((s, i) => `<label class="nav-item" for="tab-${i}">${esc(s.title)}</label>`),
    ...(hasSourcesTab ? [`<label class="nav-item" for="tab-${sourcesTabIndex}">信息来源</label>`] : []),
  ].join("\n")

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
  const sectionPanels = sections
    .map((s, idx) => {
      const chartHtml = buildSectionChart(s)
      // 2026-09-01 防御：内层数组形状兜底（同输入兜底注释）
      const safeTable = Array.isArray(s.table) ? s.table : []
      const safeBullets = Array.isArray(s.bullets) ? s.bullets : []
      const tableHtml =
        safeTable.length > 0
          ? safeTable
              .map(
                (t) => `<table class="data-table">
              <thead><tr>${(Array.isArray(t?.headers) ? t.headers : []).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
              <tbody>${(Array.isArray(t?.rows) ? t.rows : [])
                .map((r) => `<tr>${(Array.isArray(r) ? r : []).map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
                .join("")}</tbody>
            </table>`,
              )
              .join("")
          : ""
      const bulletsHtml =
        safeBullets.length > 0
          ? `<ul class="bullets">${safeBullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`
          : ""
      const blocks = []
      const statHtml = buildStatCards(s.statCards ?? [])
      if (statHtml) blocks.push(statHtml)
      // 图文并排（huashu-design 编辑风）：bullets 与图表同现时组成两栏；
      // timeline 竖向过长不适合并排，保持全宽叙述流。
      if (bulletsHtml && chartHtml && s.chartType !== "timeline") {
        blocks.push(`<div class="split"><div>${bulletsHtml}</div><div class="chart-side">${chartHtml}</div></div>`)
      } else {
        if (bulletsHtml) blocks.push(bulletsHtml)
        if (chartHtml) blocks.push(chartHtml)
      }
      if (tableHtml) blocks.push(tableHtml)
      const body =
        blocks.length > 0
          ? blocks.join("\n        ")
          : `<p class="panel-empty">暂无更多数据</p>`
      return `
      <section class="panel" id="${esc(s.id)}">
        <div class="panel-head">
          <div class="panel-eyebrow"><span class="panel-index">${String(idx + 1).padStart(2, "0")}</span><span class="panel-rule"></span></div>
          <h3 class="panel-title">${esc(s.title)}</h3>
        </div>
        <p class="panel-summary">${esc(s.summary)}</p>
        ${body}
      </section>`
    })
    .join("\n")

  // 信息来源面板（确定性渲染：真实 sourceUrls 按类型分组 + 全局编号与正文 [n] 引用对齐）
  const sourcesPanelHtml = hasSourcesTab
    ? `
      <section class="panel">
        <div class="panel-head">
          <div class="panel-eyebrow"><span class="panel-index">SRC</span><span class="panel-rule"></span></div>
          <h3 class="panel-title">信息来源</h3>
        </div>
        <p class="panel-summary">共 ${sourceList.length} 条真实检索来源，按类型分层；编号与正文 [n] 引用标记对应。沙箱预览内链接不可点击，下载 HTML 后可打开原文。</p>
        ${buildSourcesGroupsHtml(sourceList)}
      </section>`
    : ""
  const panels = hasSourcesTab ? `${sectionPanels}\n    ${sourcesPanelHtml}` : sectionPanels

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

  // 设计规范（huashu-design skill · Warm Editorial 暖纸编辑风，2026-09-01）
  // 色彩推导：oklch 低饱和印刷感（chroma≈0.03-0.06），奶油纸底 + 陶土橙主色 + 暖近黑墨色
  // 反 slop：无左 border accent、无顶部色条、无渐变；serif 标题 × sans 正文混排
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(topic)}</title>
<style>
:root {
  --bg:#F7F3EC; --surface:#FDFBF7; --surface-2:#F3EDE2; --surface-3:#ECE4D6;
  --ink:#191919; --ink-2:#52504A; --muted:#8C877C; --line:#E3DBCC;
  --primary:#C15F3C; --primary-deep:#9A4A2F; --primary-soft:#F4E4DB;
  --accent:#B45309; --green:#5C7A52; --green-soft:#EAEFE3;
  --red:#B3402E; --red-soft:#F6E4DF; --amber:#B45309; --amber-soft:#F6EDDC;
  --chart-1:#C15F3C; --chart-2:#5C7A52; --chart-3:#B99530; --chart-4:#6B7FA3; --chart-5:#9A6B4F; --chart-6:#4E8069;
  --heat-up-0:#F6EDDC; --heat-up-1:#EFDCBA; --heat-up-2:#E2BD8C; --heat-up-3:#CE9258; --heat-up-4:#A65B2B;
  --heat-down-0:#ECEFF2; --heat-down-1:#D3DCE4; --heat-down-2:#ABBECC; --heat-down-3:#7C97AF; --heat-down-4:#48697F;
  --font-display:"Songti SC","Noto Serif SC","Source Han Serif SC",STSong,SimSun,Georgia,"Times New Roman",serif;
  --font-body:"Fira Sans",-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  --shadow:0 1px 2px rgba(25,25,25,.04), 0 10px 28px -20px rgba(25,25,25,.18);
  --radius:10px;
}
@property --n { syntax:"<integer>"; initial-value:0; inherits:false; }
* { box-sizing:border-box; margin:0; padding:0; }
html { -webkit-text-size-adjust:100%; scroll-behavior:smooth; }
body { font-family:var(--font-body); background:var(--bg); color:var(--ink); line-height:1.75; padding:0 0 40px; }
a { color:inherit; }

/* ── Layer 1: Hero 报头（刊头式：奶油纸底 + 陶土顶线，serif 大标题） ── */
.hero { background:var(--bg); padding:40px 32px 26px; border-bottom:1px solid var(--line); position:relative; }
.hero::before { content:""; position:absolute; top:0; left:0; right:0; height:5px; background:var(--primary); }
.hero-inner { max-width:1180px; margin:0 auto; }
.hero-badge { display:inline-flex; align-items:center; gap:7px; font-size:11.5px; font-weight:650; letter-spacing:.16em; text-transform:uppercase; color:var(--primary-deep); margin-bottom:16px; }
.hero-badge::before { content:""; width:7px; height:7px; border-radius:50%; background:var(--primary); }
.hero-title { font-family:var(--font-display); font-size:34px; font-weight:600; line-height:1.3; letter-spacing:.01em; color:var(--ink); max-width:780px; text-wrap:balance; }
.hero-summary { font-size:14.5px; line-height:1.9; color:var(--ink-2); max-width:820px; margin-top:14px; padding:14px 18px; background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); text-align:justify; }
.hero-meta { display:flex; flex-wrap:wrap; gap:8px; margin-top:18px; }
.chip { font-size:12px; color:var(--ink-2); background:transparent; border:1px solid var(--line); padding:4px 11px; border-radius:6px; }
.chip b { color:var(--ink); font-weight:650; }

/* ── 通用卡片容器 ── */
.container { max-width:1180px; margin:0 auto; padding:0 32px; }

/* ── Layer 2: KPI 行（hairline 分隔，无顶部色条） ── */
.kpi-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:14px; margin:-22px auto 30px; }
.kpi-card { background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:18px 20px 16px; box-shadow:var(--shadow); position:relative; overflow:hidden; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 70ms); }
.kpi-label { display:block; font-size:12px; color:var(--muted); font-weight:500; margin-bottom:8px; }
.kpi-value { display:flex; align-items:baseline; font-family:var(--font-display); font-size:32px; font-weight:600; color:var(--ink); font-variant-numeric:tabular-nums; letter-spacing:-.01em; line-height:1; min-height:36px; }
.kpi-value .rest { font-size:inherit; }
.kpi-value .roll { counter-reset:n var(--n); animation:roll 1.3s cubic-bezier(.16,1,.3,1) both; animation-delay:calc(.2s + var(--i) * 90ms); }
.kpi-value .roll::before { content:counter(n); }
.kpi-delta { display:inline-block; font-size:11.5px; font-weight:600; margin-top:8px; padding:2px 8px; border-radius:5px; color:var(--ink-2); background:var(--surface-3); }
.kpi-card.positive .kpi-delta { color:var(--green); background:var(--green-soft); }
.kpi-card.negative .kpi-delta { color:var(--red); background:var(--red-soft); }

/* ── 入场动画 ── */
@keyframes fadeUp { from { opacity:0; transform:translateY(12px); } to { opacity:1; transform:translateY(0); } }
@keyframes roll { to { --n:var(--target); } }

/* ── Layer 3: Tab 导航（sticky，radio 纯 CSS Tab） ── */
.tab-state { display:none; }
.nav { position:sticky; top:0; z-index:5; display:flex; gap:6px; flex-wrap:wrap; background:rgba(253,251,247,.88); backdrop-filter:blur(10px); border:1px solid var(--line); border-radius:9px; padding:6px; margin:0 0 22px; box-shadow:var(--shadow); }
.nav-item { padding:9px 15px; border-radius:7px; color:var(--ink-2); font-size:13px; font-weight:550; transition:all .18s ease; border:1px solid transparent; cursor:pointer; user-select:none; }
.nav-item:hover { background:var(--surface-3); color:var(--ink); }
${tabActiveCss}

/* ── Layer 3: Tab 面板 ── */
.panel { display:none; background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:26px 28px; box-shadow:var(--shadow); }
${tabPanelCss}
.panel-head { margin-bottom:12px; }
.panel-eyebrow { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
.panel-index { font-family:var(--font-display); font-size:12.5px; font-weight:600; color:var(--primary-deep); padding:2px 9px; border:1px solid var(--primary-soft); background:var(--primary-soft); border-radius:4px; letter-spacing:.08em; }
.panel-rule { flex:1; height:1px; background:var(--line); }
.panel-title { font-family:var(--font-display); font-size:21px; font-weight:600; color:var(--ink); letter-spacing:.01em; line-height:1.4; text-wrap:balance; }
.panel-summary { font-size:14px; color:var(--ink-2); margin-bottom:18px; max-width:64em; text-wrap:pretty; }
.panel-empty { font-size:13px; color:var(--muted); }

/* 迷你指标卡（statCards） */
.mini-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin:4px 0 16px; }
.mini-card { background:var(--surface-2); border:1px solid var(--line); border-radius:8px; padding:12px 14px; display:flex; flex-direction:column; gap:2px; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 60ms); }
.mini-label { font-size:11px; color:var(--muted); font-weight:500; }
.mini-value { font-size:21px; font-weight:700; color:var(--ink); font-variant-numeric:tabular-nums; }
.mini-delta { font-size:11px; font-weight:600; color:var(--green); }
.mini-card.negative .mini-delta { color:var(--red); }

/* 要点（编辑风：陶土小方块 + 首行数字强调，text-wrap:pretty） */
.bullets { list-style:none; margin:0 0 18px; }
.bullets li { font-size:13.5px; color:var(--ink-2); padding:8px 0 8px 22px; position:relative; text-wrap:pretty; }
.bullets li::before { content:""; position:absolute; left:2px; top:17px; width:7px; height:7px; background:var(--primary); opacity:.85; }
.bullets li::after { content:""; position:absolute; left:0; right:0; bottom:0; height:1px; background:var(--line); }

/* ── 图文并排：要点 + 图表两栏（≥960px 生效，宽屏利用） ── */
.split { display:grid; grid-template-columns:minmax(0,7fr) minmax(0,6fr); gap:26px; align-items:start; margin:6px 0 4px; }
.split .bullets { margin-bottom:0; }
.split .chart-side { min-width:0; }
@media (max-width:960px) { .split { grid-template-columns:1fr; } }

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
.bar-fill { display:block; height:100%; background:var(--primary); border-radius:8px; transform-origin:left; transform:scaleX(0); animation:growBar .9s cubic-bezier(.16,1,.3,1) both; animation-delay:calc(.15s + var(--i) * 60ms); }
.bar-value { position:absolute; right:8px; top:50%; transform:translateY(-50%); font-size:10.5px; font-weight:700; color:#fff; text-shadow:0 1px 2px rgba(0,0,0,.35); }
.bar-row:hover .bar-fill { filter:brightness(1.08); }
.bar-display { width:74px; color:var(--ink); font-weight:650; font-variant-numeric:tabular-nums; flex:none; }
@keyframes growBar { from { transform:scaleX(0); } to { transform:scaleX(1); } }

/* ── 图表：时间轴（timeline） ── */
.tl { position:relative; margin:12px 0 18px; }
.tl::before { content:""; position:absolute; left:8px; top:10px; bottom:10px; width:2px; background:var(--line); }
.tl-item { display:grid; grid-template-columns:112px 1fr; gap:16px; position:relative; margin-bottom:18px; animation:fadeUp .5s ease both; animation-delay:calc(var(--i) * 55ms); }
.tl-marker { display:flex; align-items:center; gap:10px; }
.tl-dot { width:12px; height:12px; border-radius:50%; background:var(--tc); border:2px solid var(--surface); box-shadow:0 0 0 2px var(--tc); z-index:1; flex:none; }
.tl-date { font-size:11px; color:var(--ink-2); font-weight:650; white-space:nowrap; }
.tl-card { background:var(--surface-2); border:1px solid var(--line); border-radius:12px; padding:12px 14px; }
.tl-tag { display:inline-block; font-size:11px; font-weight:650; padding:2px 8px; border-radius:6px; border:1px solid var(--line); margin-bottom:6px; }
.tl-title { font-size:14.5px; font-weight:700; color:var(--ink); margin-bottom:4px; }
.tl-desc { font-size:12.5px; color:var(--ink-2); }

/* ── 图表：热力图（heatmap） ── */
.hm { margin:12px 0 18px; }
.hm-table { width:100%; border-collapse:collapse; font-size:12.5px; }
.hm-table th, .hm-table td { border:1px solid var(--line); padding:8px 10px; text-align:center; }
.hm-col, .hm-row { background:var(--surface-3); color:var(--ink); font-weight:650; }
.hm-col { min-width:64px; }
.hm-row { text-align:left; white-space:nowrap; }
.hm-corner { background:var(--surface-2); }
.hm-cell { color:var(--ink); font-weight:700; font-variant-numeric:tabular-nums; }
.hm-caption { font-size:11px; color:var(--muted); margin-top:8px; }

/* ── 图表：雷达（radar） ── */
.radar-wrap { display:flex; flex-direction:column; align-items:center; margin:12px 0 18px; }
.radar-svg { width:100%; max-width:340px; height:auto; }
.radar-ring { fill:none; stroke:var(--line); stroke-width:1; }
.radar-axis { stroke:var(--line); stroke-width:1; }
.radar-data { animation:fadeUp .6s ease both; }
.radar-poly { fill:var(--primary); fill-opacity:.18; stroke:var(--primary); stroke-width:2; transform-box:fill-box; transform-origin:center; animation:growRadar .9s cubic-bezier(.16,1,.3,1) both; }
.radar-dot { fill:var(--primary); }
.radar-val { font-size:7px; fill:var(--ink); font-weight:700; }
.radar-label { font-size:10px; fill:var(--ink-2); font-weight:600; }
.radar-caption { font-size:12px; color:var(--muted); margin-top:8px; }
.radar-name { color:var(--ink); font-weight:700; }
@keyframes growRadar { from { transform:scale(.6); opacity:0; } to { transform:scale(1); opacity:1; } }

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
  .kpi-value .roll, .bar-fill, .donut-seg, .radar-poly { animation:none !important; }
  /* 修复（2026-08-30）：关闭动画时 --n 停在初始值 0，counter 显示 0，
     与 .rest 拼成 "0.6 GWh" 而非 "336.6 GWh"。低动效用户应直接看到最终整数。 */
  .kpi-value .roll { counter-reset:n var(--target); }
  /* 修复（2026-09-01 第三轮）：.bar-fill 基础态 scaleX(0)、.donut-seg 基础态
     dasharray 0 100 均为"不可见初始态"，动画被禁用后若不覆盖终态，
     柱状图/甜甜圈对低动效用户永久空白（与上面 KPI roll 同类问题）。 */
  .bar-fill { transform:scaleX(1); }
  .donut-seg { stroke-dasharray:var(--dash) var(--gap); stroke-dashoffset:calc(25 - var(--cum)); }
}

/* ── 信息来源章节（分层：论文 / 监管一手 / 社区 / 网络） ── */
.src-group { margin:6px 0 22px; }
.src-head { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
.src-count { font-size:11.5px; color:var(--muted); }
.src-list { list-style:none; margin:0; }
.src-item { display:flex; align-items:baseline; gap:10px; padding:7px 0; border-bottom:1px solid var(--line); font-size:12.5px; }
.src-item:last-child { border-bottom:none; }
.src-num { font-family:var(--font-display); color:var(--primary-deep); font-weight:600; flex:none; min-width:36px; font-variant-numeric:tabular-nums; }
.src-badge { flex:none; font-size:10.5px; font-weight:650; padding:2px 8px; border-radius:5px; letter-spacing:.04em; }
.src-badge-paper { color:#4E5FA3; background:#E9ECF6; }
.src-badge-reg { color:#9A4A2F; background:var(--primary-soft); }
.src-badge-comm { color:#4E8069; background:#E5EEE8; }
.src-badge-web { color:var(--ink-2); background:var(--surface-3); }
.src-link { color:var(--ink-2); text-decoration:none; border-bottom:1px dotted var(--muted); word-break:break-all; }
.src-link:hover { color:var(--primary-deep); border-bottom-color:var(--primary-deep); }

/* ── 响应式 ── */
@media (max-width:820px) {
  .kpi-grid { grid-template-columns:repeat(2,1fr); }
  .donut-wrap { grid-template-columns:1fr; }
  .tl-item { grid-template-columns:1fr; gap:6px; }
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
    <h1 class="hero-title">${esc(reportTitleText)}</h1>
    ${execSummaryText ? `<p class="hero-summary">${esc(execSummaryText)}</p>` : ""}
    <div class="hero-meta">
      <span class="chip"><b>${sections.length}</b> 章节</span>
      ${sourceList.length > 0 ? `<span class="chip"><b>${sourceList.length}</b> 信息来源</span>` : ""}
      <span class="chip">${new Date().toLocaleDateString("zh-CN", { year:"numeric", month:"long", day:"numeric" })}</span>
      <span class="chip">纯 CSS 渲染</span>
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
