"use client"

/**
 * DeepResearchCard 左栏对话流交互卡（Gemini 双栏 · 2026-08-30）
 *
 * 定位：挂在左栏对话框内。
 *   Stage 1 Clarify — <ClarifyStage />（3 题选择题 + 自定义补充，用户作答）
 *   Stage 2 Plan    — <PlanStage />（方案摘要 + 拟研究来源，用户确认「开始研究」）
 *   Stage 3 Stream  — <ResearchThinkingPanel />（思考过程滚动面板：实时显示子问题进度 + 来源检索流）
 *   Stage 4 Preview — 完成态（保留紧凑卡 + 提示右栏预览）
 *
 * 与右栏分工：
 *   交互（作答/确认）→ 左栏本卡
 *   展示（检索/报告）→ 右栏 ResearchStudio
 *
 * 思考过程滚动：stream 阶段左栏实时滚动显示 store 中的来源检索动态与子问题进度，
 * 让对话流随研究进行持续更新，体现"互动交流延续"。仅读 store（不开 EventSource，避免与右栏双连接）。
 */

import { useEffect, useRef } from "react"
import { motion } from "framer-motion"
import {
  Telescope,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
  Globe,
  Search,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { ClarifyStage } from "./clarify-stage"
import { PlanStage } from "./plan-stage"
import type { SourceFoundEvent } from "@orrix/agent-os/event-contracts"

// ─── 主组件（按 stage 渲染交互卡或滚动面板） ──────────────────────

export function DeepResearchCard({
  onReportReady,
}: {
  /** 深研报告就绪（synthesis 已生成）时回调——供外层把报告推为对话消息实现"可找回" */
  onReportReady?: (report: {
    synthesis: string
    sourceUrls: string[]
    topic: string
    model?: string
  }) => void
}) {
  const isOpen = useResearchStudioStore((s) => s.isOpen)
  const stage = useResearchStudioStore((s) => s.stage)
  const sessionId = useResearchStudioStore((s) => s.session?.sessionId ?? null)
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const model = useResearchStudioStore((s) => s.session?.model)
  const stream = useResearchStudioStore((s) => s.session?.stream)
  const error = stream?.error
  const close = useResearchStudioStore((s) => s.close)
  const sources = stream?.sources ?? []
  // 用含来源列表的 markdownSynthesis（store 已在 synthesis 末尾拼"## 参考来源"），
  // 确保推送到对话的是完整报告（含溯源），而非裸 synthesis
  const markdownSynthesis = useResearchStudioStore((s) => s.session?.preview?.markdownSynthesis)

  // 深研完成（stage="preview" 且 synthesis 就绪）→ 触发 onReportReady。
  // 修复（2026-08-31 重复/漏推双向问题）：原来用 boolean ref 防重复——组件重挂载后
  // ref 重置导致同一报告重复推送（配合外层镜像逻辑会把 45KB 报告存多份）；
  // 而同一页面内不重挂载开启第二次研究时 ref 又保持 true 导致新报告永远漏推。
  // 改为记录「已上报的 sessionId」：每个新研究会话只上报一次，重挂载/重渲染不再重复。
  const reportedSessionRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      stage === "preview" &&
      (stream?.synthesis || markdownSynthesis) &&
      sessionId &&
      reportedSessionRef.current !== sessionId
    ) {
      reportedSessionRef.current = sessionId
      onReportReady?.({
        synthesis: markdownSynthesis || stream!.synthesis!,
        sourceUrls: sources,
        topic,
        model,
      })
    }
  }, [stage, stream?.synthesis, sources, markdownSynthesis, onReportReady, topic, model, sessionId])

  if (!isOpen || !topic) return null

  // clarify / plan → 可交互内嵌卡（用户在对话流里作答/确认）
  if (stage === "clarify" || stage === "plan") {
    return (
      <div className="my-2">
        <InteractiveCard topic={topic} stage={stage} />
      </div>
    )
  }

  // stream → 滚动思考面板（实时研究动态）；preview → 完成态
  return (
    <ResearchThinkingPanel
      topic={topic}
      stage={stage}
      stream={stream}
      error={!!error}
      onClose={close}
    />
  )
}

// ─── 交互卡（clarify / plan） ────────────────────────────────────

function InteractiveCard({ topic, stage }: { topic: string; stage: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="rounded-lg border border-border bg-card shadow-sm overflow-hidden"
      data-testid="deep-research-interactive-card"
    >
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/60 bg-muted/20">
        <Telescope className="size-4 text-primary shrink-0" />
        <span className="text-sm font-medium text-foreground truncate">
          深度研究 · {topic}
        </span>
        <span className="text-[11px] text-muted-foreground ml-auto shrink-0">
          {stage === "clarify" ? "请回答以确认研究方向" : "这是拟定的研究方向"}
        </span>
      </div>
      {stage === "clarify" ? <ClarifyStage /> : <PlanStage />}
    </motion.div>
  )
}

// ─── 思考过程滚动面板（stream / preview） ────────────────────────

function ResearchThinkingPanel({
  topic,
  stage,
  stream,
  error,
  onClose,
}: {
  topic: string
  stage: string
  stream?: {
    subQueries: string[]
    foundSources: SourceFoundEvent[]
    completedSubQueries: string[]
    synthesis?: string
    error?: { code: string; message: string }
  }
  error: boolean
  onClose: () => void
}) {
  const subQueries = stream?.subQueries ?? []
  const completedSubQueries = stream?.completedSubQueries ?? []
  const foundSources = stream?.foundSources ?? []
  const totalSubQueries = subQueries.length
  const completedCount = completedSubQueries.length
  const progress = totalSubQueries > 0 ? (completedCount / totalSubQueries) * 100 : 0

  // 面板滚动到底部（随研究动态自动滚动，体现"延续"）
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (panelRef.current) {
      panelRef.current.scrollTop = panelRef.current.scrollHeight
    }
  }, [foundSources.length, completedCount, stage])

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className={cn(
        "rounded-lg border bg-card shadow-sm overflow-hidden flex flex-col",
        error ? "border-destructive/50" : "border-border",
      )}
      data-testid="deep-research-thinking-panel"
    >
      {/* 顶部：标题 + 状态 */}
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/60 bg-muted/20 shrink-0">
        <div className="shrink-0">
          {error ? (
            <AlertCircle className="size-4 text-destructive" />
          ) : stage === "preview" ? (
            <CheckCircle2 className="size-4 text-success" />
          ) : (
            <Loader2 className="size-4 text-primary animate-spin" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground truncate">
            深度研究 · {topic}
          </div>
          <div className="text-xs text-muted-foreground">
            {stage === "stream" &&
              `AI 正在检索（已完成 ${completedCount} / ${totalSubQueries || "?"} 个子问题，${foundSources.length} 条来源，完成后自动生成报告）`}
            {stage === "preview" && "研究报告已就绪（右栏查看完整报告）"}
            {error && <span className="text-destructive">深度研究失败</span>}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          className="size-7 shrink-0"
          title="关闭研究卡片"
          aria-label="关闭深度研究"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      {/* 进度条 */}
      {stage === "stream" && totalSubQueries > 0 && (
        <div className="px-4 pt-3 shrink-0">
          <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
            <span>研究进度</span>
            <span>{Math.round(progress)}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {/* 滚动思考区：子问题 + 来源流（自动滚到底部） */}
      {stage === "stream" && (
        <div ref={panelRef} className="flex-1 min-h-0 max-h-56 overflow-y-auto px-4 py-3 space-y-2.5">
          {/* 子问题清单 */}
          {subQueries.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <Search className="size-3 text-muted-foreground" />
                <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
                  研究子问题
                </span>
              </div>
              <div className="space-y-1">
                {subQueries.map((sq, i) => {
                  const done = completedSubQueries.includes(sq)
                  return (
                    <div key={sq} className="flex items-center gap-2 text-xs">
                      {done ? (
                        <CheckCircle2 className="size-3 text-success shrink-0" />
                      ) : (
                        <span className="size-3 rounded-full border border-current text-muted-foreground shrink-0" />
                      )}
                      <span className={cn("truncate", done ? "text-foreground/60" : "text-foreground")}>
                        {sq}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* 来源检索流（滚动追加） */}
          {foundSources.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <Globe className="size-3 text-muted-foreground" />
                <span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
                  检索到 {foundSources.length} 条来源
                </span>
              </div>
              <div className="space-y-1.5">
                {foundSources.slice(-15).map((src) => (
                  <div key={src.url} className="flex items-start gap-2 text-xs">
                    <span className="size-3 rounded-full bg-primary/20 text-primary flex items-center justify-center text-[8px] shrink-0 mt-0.5">
                      ·
                    </span>
                    <div className="min-w-0">
                      <div className="text-foreground/80 line-clamp-1">{src.title}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{src.domain}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 空态 */}
        </div>
      )}
    </motion.div>
  )
}
