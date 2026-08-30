"use client"

/**
 * ResearchStudio 右栏展示面板（Gemini 双栏 · 2026-08-30）
 *
 * 定位：纯展示面板（无用户输入能力），只承载两个展示阶段：
 *   Stage 3 Stream  — 流式检索进度（子问题进度 + 来源网格实时增长）
 *   Stage 4 Preview — 报告预览（Markdown 图文 / HTML 交互，右上角 生成/切码/下载/全屏）
 *
 * 说明：Clarify（盘问）/ Plan（方案）两个**交互**阶段在左栏对话流内
 *      （由 DeepResearchCard 承载），本面板只在进入 stream/preview 时打开。
 */

import { Suspense } from "react"
import dynamic from "next/dynamic"
import { motion, AnimatePresence } from "framer-motion"
import { Telescope, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useResearchStudioStore } from "@/stores/research-studio-store"

// Phase R: StreamStage 涉及 SSE + 进度展示，使用动态导入避免首屏 hydration 阻塞
const StreamStage = dynamic(
  () => import("./stream-stage").then((m) => m.StreamStage),
  { ssr: false },
)

// PreviewStage 同理（懒加载 MarkdownRenderer / fullscreen dialog）
const PreviewStage = dynamic(
  () => import("./preview-stage").then((m) => m.PreviewStage),
  { ssr: false },
)

// ─── 主组件 ────────────────────────────────────────────────────────

export function ResearchStudio() {
  const isOpen = useResearchStudioStore((s) => s.isOpen)
  const stage = useResearchStudioStore((s) => s.stage)
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const close = useResearchStudioStore((s) => s.close)

  // 仅承载 stream / preview 两个展示阶段；clarify/plan 在左栏交互，不渲染本面板
  if (!isOpen || (stage !== "stream" && stage !== "preview")) return null

  return (
    <motion.div
      initial={{ opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 16 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="h-full flex flex-col bg-background border-l border-border overflow-hidden"
      data-testid="research-studio-panel"
    >
      {/* 顶部标题栏 */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border bg-card shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Telescope className="size-4 text-primary shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground truncate">
              深度研究
            </div>
            {topic && (
              <div className="text-xs text-muted-foreground truncate" title={topic}>
                {topic}
              </div>
            )}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={close}
          title="关闭研究面板"
          aria-label="关闭研究面板"
          className="size-7"
        >
          <X className="size-4" />
        </Button>
      </div>

      {/* 阶段提示条 */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-muted/30 shrink-0">
        <Telescope className="size-3.5 text-primary" />
        <span className="text-xs font-medium text-foreground">
          {stage === "stream" ? "流式检索中" : "研究报告"}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {stage === "stream"
            ? "AI 助手正在多源检索并聚合证据"
            : "右上角可生成 HTML 交互预览"}
        </span>
      </div>

      {/* 展示主体 */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <AnimatePresence mode="wait">
          {stage === "stream" && (
            <motion.div
              key="stream"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18 }}
            >
              <Suspense fallback={<StageFallback text="正在加载研究视图..." />}>
                <StreamStage />
              </Suspense>
            </motion.div>
          )}
          {stage === "preview" && (
            <motion.div
              key="preview"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18 }}
              // 修复（2026-08-30）：补 h-full min-h-0 闭合 flex 高度链，
              // 否则 PreviewStage 的 h-full 坍缩、iframe 无法约束高度导致 HTML 被截断
              className="h-full min-h-0"
            >
              <Suspense fallback={<StageFallback text="正在加载报告..." />}>
                <PreviewStage />
              </Suspense>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  )
}

// ─── Stage 加载占位 ──────────────────────────────────────────────

function StageFallback({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center h-full p-8">
      <div className="text-sm text-muted-foreground">{text}</div>
    </div>
  )
}
