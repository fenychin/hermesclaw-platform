"use client"

/**
 * DeepResearchCard（v3.45 升级 · 2026-08-29 修正版）
 *
 * 用户修正要求（最终）：
 * - 不要中央弹窗（覆盖式） —— 不再使用 createPortal + fixed overlay
 * - 不要占右栏（与 live-browser 互斥）—— 但需要并列双窗口
 * - 「并列双窗口：左边对话框 + 右边详细内容输出」 —— 用户真正要的是 ResizablePanel 右栏
 *   （左栏对话气泡始终可见，右栏显示深度研究 4 阶段流式内容）
 *
 * 实现策略：
 * - DeepResearchCard 本身**只渲染折叠态标题卡**，挂在对话流顶部
 * - 触发"展开"时不弹窗，而是 setExpanded(true) 触发右栏 ResizablePanel 渲染 ResearchStudio
 * - 右栏宽度 = 40%，确保深度研究图表充分展示
 * - 折叠态卡始终显示（即使右栏已打开），让用户看到状态进度
 * - 自动激活：SSE 启动时（stage=stream）自动 setExpanded(true)
 */

import { useEffect } from "react"
import { motion } from "framer-motion"
import {
  Telescope,
  ChevronRight,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useResearchStudioStore } from "@/stores/research-studio-store"

// ─── 主组件（仅折叠态卡片） ──────────────────────────────────────

export function DeepResearchCard() {
  const isOpen = useResearchStudioStore((s) => s.isOpen)
  const stage = useResearchStudioStore((s) => s.stage)
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const expanded = useResearchStudioStore((s) => s.expanded)
  const setExpanded = useResearchStudioStore((s) => s.setExpanded)
  const stream = useResearchStudioStore((s) => s.session?.stream)
  const error = stream?.error
  const foundSourcesCount = stream?.foundSources?.length ?? 0
  const completedSubQueries = stream?.completedSubQueries?.length ?? 0
  const totalSubQueries = stream?.subQueries?.length ?? 0
  const close = useResearchStudioStore((s) => s.close)

  // 自动激活：SSE 连接建立时自动展开右栏（除非用户已手动折叠且无新事件）
  // 实际行为：openWith 默认 expanded=true，这里仅处理「用户折叠后又遇新阶段」的边界情况
  useEffect(() => {
    if (stage === "stream" && !expanded && !error) {
      setExpanded(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage])

  if (!isOpen || !topic) return null

  // 折叠态卡片：始终显示在对话流顶部
  // 点击 / 已展开 → 右栏显示 ResearchStudio
  return (
    <CollapsedCard
      topic={topic}
      stage={stage}
      foundSourcesCount={foundSourcesCount}
      completedSubQueries={completedSubQueries}
      totalSubQueries={totalSubQueries}
      error={!!error}
      expanded={expanded}
      onExpand={() => setExpanded(true)}
      onClose={close}
    />
  )
}

// ─── 折叠态卡片 ─────────────────────────────────────────────────

function CollapsedCard({
  topic,
  stage,
  foundSourcesCount,
  completedSubQueries,
  totalSubQueries,
  error,
  expanded,
  onExpand,
  onClose,
}: {
  topic: string
  stage: string
  foundSourcesCount: number
  completedSubQueries: number
  totalSubQueries: number
  error: boolean
  expanded: boolean
  onExpand: () => void
  onClose: () => void
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.2 }}
      className={cn(
        "mx-auto max-w-2xl my-2 rounded-lg border bg-card shadow-sm overflow-hidden",
        error ? "border-destructive/50" : "border-border",
      )}
      data-testid="deep-research-collapsed-card"
    >
      <div className="flex items-center gap-2 px-4 py-3">
        {/* 状态图标 */}
        <div className="shrink-0">
          {error ? (
            <AlertCircle className="size-4 text-destructive" />
          ) : stage === "preview" ? (
            <CheckCircle2 className="size-4 text-success" />
          ) : stage === "idle" ? (
            <Telescope className="size-4 text-muted-foreground" />
          ) : (
            <Loader2 className="size-4 text-primary animate-spin" />
          )}
        </div>

        {/* 标题 + 状态文字（点击展开右栏） */}
        <button
          type="button"
          onClick={onExpand}
          className="flex-1 min-w-0 text-left"
          disabled={expanded}
          data-testid="deep-research-expand-trigger"
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground truncate">
              深度研究 · {topic}
            </span>
            {expanded && (
              <span className="text-[10px] text-primary bg-primary/10 px-1.5 py-0.5 rounded shrink-0">
                右栏已展开
              </span>
            )}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
            {stage === "clarify" && "AI 助手正在向你确认研究方向"}
            {stage === "plan" && "已拟定研究方案，等待你开始"}
            {stage === "stream" &&
              `检索中（${completedSubQueries} / ${totalSubQueries || "?"} 个子问题，${foundSourcesCount} 条来源）`}
            {stage === "preview" && "研究报告已就绪，点击查看完整报告"}
            {stage === "idle" && "准备中…"}
            {error && <span className="text-destructive">深度研究失败</span>}
          </div>
        </button>

        {/* 操作按钮 */}
        <div className="flex items-center gap-1 shrink-0">
          {!expanded && (
            <Button
              variant="default"
              size="sm"
              onClick={onExpand}
              className="h-7 px-2.5 text-xs"
              data-testid="deep-research-expand-btn"
            >
              <ExternalLink className="size-3 mr-1" />
              在右栏打开
              <ChevronRight className="size-3 ml-0.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={(e) => {
              e.stopPropagation()
              onClose()
            }}
            className="size-7"
            title="关闭研究卡片"
            aria-label="关闭深度研究"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* 子问题进度条（仅 stream 阶段） */}
      {stage === "stream" && totalSubQueries > 0 && (
        <div className="px-4 pb-3">
          <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
            <span>研究进度</span>
            <span>{Math.round((completedSubQueries / totalSubQueries) * 100)}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary transition-all duration-300"
              style={{
                width: `${(completedSubQueries / totalSubQueries) * 100}%`,
              }}
            />
          </div>
        </div>
      )}
    </motion.div>
  )
}
