"use client"

/**
 * ResearchStudio 主组件（CLAUDE.md §11.7 反模式 1+2+3）
 *
 * 4 阶段交互框架：
 *   Stage 1 Clarify  → Stage 2 Plan  → Stage 3 Stream (SSE)  → Stage 4 Preview
 *
 * 设计要点：
 * - 复用 ResizablePanelGroup 模式（与 LiveBrowserPanel 共存）
 * - 4 个 Stage 子组件独立文件，本文件仅做编排与状态路由
 * - 全程 useResearchStudioStore（不引入额外 React Context，避免 §11.7 反模式 2）
 * - 单一 SSE 连接（EventSource 在 StreamStage 内 useEffect 控制，避免重复连接）
 */

import { Suspense } from "react"
import dynamic from "next/dynamic"
import { motion, AnimatePresence } from "framer-motion"
import { Telescope, X, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { ClarifyStage } from "./clarify-stage"
import { PlanStage } from "./plan-stage"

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

// ─── 4 阶段导航条（顶部进度条） ─────────────────────────────────

type NavItem = {
  key: "clarify" | "plan" | "stream" | "preview"
  label: string
}

const STAGE_NAV: NavItem[] = [
  { key: "clarify", label: "盘问" },
  { key: "plan", label: "方案" },
  { key: "stream", label: "检索" },
  { key: "preview", label: "报告" },
]

function StageNav({
  current,
  onJump,
}: {
  current: "clarify" | "plan" | "stream" | "preview" | "idle"
  onJump: (key: "clarify" | "plan" | "stream" | "preview") => void
}) {
  // 已完成步骤才允许向前跳转（避免误点跳到未完成的阶段）
  const currentIdx = STAGE_NAV.findIndex((s) => s.key === current)
  const canJump = (i: number) => i < currentIdx // 只允许往回跳

  return (
    <div className="flex items-center gap-1 px-4 py-2 border-b border-border bg-muted/30">
      {STAGE_NAV.map((item, i) => {
        const active = current === item.key
        const completed = i < currentIdx
        const allowed = canJump(i)
        return (
          <button
            key={item.key}
            type="button"
            disabled={!active && !allowed}
            onClick={() => onJump(item.key)}
            className={cn(
              "flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors",
              active
                ? "bg-primary text-primary-foreground"
                : completed
                ? "text-foreground/70 hover:bg-accent"
                : "text-muted-foreground/60 cursor-not-allowed",
            )}
            title={
              allowed || active
                ? `${item.label} 阶段`
                : "请先完成前一阶段"
            }
          >
            <span
              className={cn(
                "inline-block size-4 rounded-full text-center leading-4 text-[10px]",
                active
                  ? "bg-primary-foreground/30"
                  : completed
                  ? "bg-success/30 text-success"
                  : "bg-muted-foreground/20",
              )}
            >
              {completed ? "✓" : i + 1}
            </span>
            {item.label}
          </button>
        )
      })}
    </div>
  )
}

// ─── 主组件 ────────────────────────────────────────────────────────

export function ResearchStudio() {
  const isOpen = useResearchStudioStore((s) => s.isOpen)
  const stage = useResearchStudioStore((s) => s.stage)
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const close = useResearchStudioStore((s) => s.close)
  const reset = useResearchStudioStore((s) => s.reset)
  const setStage = useResearchStudioStore((s) => s.setStage)

  if (!isOpen) return null

  const handleClose = () => {
    // 关闭时同时复位 store（避免下次打开残留下上次会话状态）
    close()
    // 注意：reset() 会在 Studio 卸载后清空。close() 已清空 stage，
    // session 保留用于「重新打开后回到预览页」的体验（用户决策 §4）
  }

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
        <div className="flex items-center gap-1 shrink-0">
          {stage !== "idle" && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                if (confirm("确定重新开始研究？当前进度会丢失。")) {
                  reset()
                }
              }}
              title="重新开始"
              className="size-7"
            >
              <RotateCcw className="size-3.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={handleClose}
            title="关闭研究面板"
            aria-label="关闭研究面板"
            className="size-7"
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      {/* 阶段导航 */}
      <StageNav current={stage} onJump={setStage} />

      {/* Stage 主体 */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <AnimatePresence mode="wait">
          {stage === "clarify" && (
            <motion.div
              key="clarify"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18 }}
            >
              <ClarifyStage />
            </motion.div>
          )}
          {stage === "plan" && (
            <motion.div
              key="plan"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.18 }}
            >
              <PlanStage />
            </motion.div>
          )}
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
