"use client";

/**
 * Search Entry Board —— MVP 联网搜索入口 UX 收敛版容器
 *
 * 在 chat 页面顶部常驻：
 * - 默认态：仅显示一条「打开联网搜索」按钮条，点击展开为完整入口
 * - 展开态：含 SearchEntryBar + ExecutionDepthToggle + LiveBrowserButton + 状态条 + 证据抽屉入口
 * - 搜索跑完后：成功按钮「填入对话」会把 evidence 摘要回填到 ui-store.newTopicInput,
 *               失败按钮「查看失败原因」打开证据抽屉
 * - 不动 CommandBox 既有 search 通路，两套机制并存（按需使用）
 *
 * 三域边界：
 * - 仅 fetch 现有 /api/search/runs 与现存的 browser session 端点，不侵入 Hermes / OpenClaw
 * - 容器持本地 useState（深度档、展开态）；不引入新 store
 */

import { useCallback, useEffect, useState } from "react"
import { ChevronDown, ChevronUp, Globe, X } from "lucide-react"
import { motion, AnimatePresence } from "framer-motion"
import { cn } from "@/lib/utils"
import { SearchEntryBar } from "./search-entry-bar"
import { ExecutionDepthToggle, type SearchDepthMode } from "./execution-depth-toggle"
import { LiveBrowserButton } from "./live-browser-button"
import { SearchRunStatusBar } from "./search-run-status-bar"
import { SearchEvidenceDrawer } from "./search-evidence-drawer"
import { useSearchRun } from "@/hooks/use-search-run"
import { useUiStore } from "@/stores/ui-store"

export interface SearchEntryBoardProps {
  /** 是否启用（用户在 chat 页 + hasMessages 时启用；空态不展示避免视觉竞争）*/
  enabled?: boolean
}

export function SearchEntryBoard({ enabled = true }: SearchEntryBoardProps) {
  const [open, setOpen] = useState(false)
  const [depth, setDepth] = useState<SearchDepthMode>("standard")
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [reviewToastShown, setReviewToastShown] = useState(false)
  // P2-3.1: inline 接管按钮 loading 态, 避免与 hook 内部状态耦合
  const [handoffSubmitting, setHandoffSubmitting] = useState(false)
  // 本地输入态独立于 CommandBox 共享的 ui-store.newTopicInput：
  // 两者各自持有一段互不污染；evidence 填入对话时显式触发 onFill。
  const [query, setQuery] = useState("")

  const {
    snapshot,
    dispatch,
    requestHandoff,
    resolveHandoff,
    clear,
    liveBrowserUrl,
  } = useSearchRun()

  const setInput = useUiStore((s) => s.setNewTopicInput)

  // 成功时主动提示用户去抽屉看结果；不自动塞 input（用户应主动决定）
  useEffect(() => {
    if (snapshot.phase === "succeeded" && !reviewToastShown) {
      setReviewToastShown(true)
    }
    if (snapshot.phase === "idle") {
      setReviewToastShown(false)
    }
  }, [snapshot.phase, reviewToastShown])

  const handleSend = useCallback(
    (text: string) => {
      if (!text.trim() || snapshot.phase !== "idle") return
      void dispatch({ query: text, depth })
    },
    [snapshot.phase, depth, dispatch],
  )

  const handleCancel = useCallback(() => {
    clear()
  }, [clear])

  // P2-3.1: inline 接管 — 「继续尝试」
  const handleContinue = useCallback(async () => {
    if (handoffSubmitting) return
    setHandoffSubmitting(true)
    try {
      const ok = await resolveHandoff({ decision: "continue" })
      if (!ok) {
        // toast 失败, 保留 handoff_required 让用户重试
        // eslint-disable-next-line no-console
        console.warn("[search-board] 继续尝试决策失败, 保留当前状态")
      }
    } finally {
      setHandoffSubmitting(false)
    }
  }, [handoffSubmitting, resolveHandoff])

  // P2-3.1: inline 接管 — 「取消搜索」
  const handleHandoffCancel = useCallback(async () => {
    if (handoffSubmitting) return
    setHandoffSubmitting(true)
    try {
      const ok = await resolveHandoff({ decision: "cancel" })
      if (!ok) {
        // eslint-disable-next-line no-console
        console.warn("[search-board] 取消搜索决策失败, 保留当前状态")
      }
    } finally {
      setHandoffSubmitting(false)
    }
  }, [handoffSubmitting, resolveHandoff])

  const handleFillIntoChat = useCallback(() => {
    // 把 evidence 摘要写到 ui-store.newTopicInput，
    // 用户回到 CommandBox 即可直接基于这些上下文发送
    const summaryBlock = [
      "[联网搜索结果已就绪]",
      snapshot.sourceUrls.length > 0
        ? `【来源】: ${snapshot.sourceUrls.join(", ")}`
        : "【来源】: （无）",
      snapshot.riskLevel ? `【风险等级】: ${snapshot.riskLevel}` : null,
    ]
      .filter(Boolean)
      .join("\n")
    const next = `${query ? query.trim() + "\n\n" : ""}${summaryBlock}`
    setInput(next)
    setOpen(false)
  }, [query, snapshot.sourceUrls, snapshot.riskLevel, setInput])

  if (!enabled) return null

  const hasActiveRun =
    snapshot.phase !== "idle" &&
    snapshot.phase !== "failed" &&
    snapshot.phase !== "succeeded" &&
    snapshot.phase !== "timeout"

  return (
    <>
      <div
        data-state={open ? "open" : "closed"}
        className="px-4 md:px-8 w-full"
      >
        <div className="max-w-2xl mx-auto">
          {/* 折叠条 — 永远可见，作为入口 */}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? "收起联网搜索" : "展开联网搜索"}
            className={cn(
              "flex w-full items-center gap-2 rounded-full border border-border bg-card/70 backdrop-blur",
              "px-3 py-1.5 text-xs text-muted-foreground",
              "hover:bg-muted/40 transition-colors",
              open && "rounded-b-none border-b-0",
            )}
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Globe className="size-3" />
            </span>
            <span className="font-medium text-foreground">
              联网搜索
            </span>
            <span className="hidden sm:inline text-muted-foreground">
              · 不进入对话也能用
            </span>
            <div className="flex-1" />
            {snapshot.phase === "succeeded" && (
              <span className="text-[10px] text-success">已完成</span>
            )}
            {snapshot.phase === "failed" && (
              <span className="text-[10px] text-danger">失败</span>
            )}
            {hasActiveRun && (
              <span className="text-[10px] text-primary">执行中…</span>
            )}
            {open ? (
              <ChevronUp className="size-3.5" />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </button>

          <AnimatePresence initial={false}>
            {open && (
              <motion.div
                key="search-board"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="overflow-hidden"
              >
                <div
                  className={cn(
                    "border border-t-0 border-border rounded-b-2xl bg-card p-3 space-y-2",
                  )}
                >
                  {/* 2 档深度切换 + Live Browser 按钮 */}
                  <div className="flex items-center gap-2">
                    <ExecutionDepthToggle
                      value={depth}
                      onChange={setDepth}
                      disabled={hasActiveRun}
                    />
                    <div className="flex-1" />
                    <LiveBrowserButton
                      snapshot={snapshot}
                      onRequestHandoff={requestHandoff}
                    />
                  </div>

                  {/* 输入条 */}
                  <SearchEntryBar
                    value={query}
                    onChange={setQuery}
                    onSubmit={handleSend}
                    onCancel={handleCancel}
                    running={hasActiveRun}
                    disabled={false}
                  />

                  {/* 状态条 */}
                  <SearchRunStatusBar
                    snapshot={snapshot}
                    onOpenEvidence={() => setDrawerOpen(true)}
                    onContinue={handleContinue}
                    onCancel={handleHandoffCancel}
                    handoffSubmitting={handoffSubmitting}
                  />

                  {/* 成功 / 失败后的明确按钮群（不自动填输入，让用户决定） */}
                  {(snapshot.phase === "succeeded" ||
                    snapshot.phase === "failed" ||
                    snapshot.phase === "timeout") && (
                    <div className="flex items-center gap-2 pt-1">
                      {snapshot.phase === "succeeded" && (
                        <button
                          type="button"
                          onClick={handleFillIntoChat}
                          className={cn(
                            "rounded-md px-3 py-1.5 text-xs font-medium",
                            "bg-primary text-primary-foreground hover:bg-primary/90",
                          )}
                        >
                          填入对话
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDrawerOpen(true)}
                        className={cn(
                          "rounded-md px-3 py-1.5 text-xs",
                          "border border-border text-foreground hover:bg-muted",
                        )}
                      >
                        展开证据
                      </button>
                      <div className="flex-1" />
                      <button
                        type="button"
                        onClick={() => {
                          clear()
                          setQuery("")
                        }}
                        aria-label="关闭并重置"
                        className={cn(
                          "flex h-7 w-7 items-center justify-center rounded-full",
                          "text-muted-foreground hover:text-foreground hover:bg-muted",
                        )}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  )}

                  {/* handoff 提示：有接管 URL 但没建立接管 */}
                  {liveBrowserUrl && snapshot.phase === "handoff_required" && (
                    <div className="flex items-center gap-2 text-xs text-warning px-1">
                      <Globe className="size-3" />
                      实时浏览器接管已可用
                      <span className="font-mono text-[10px] truncate">
                        {liveBrowserUrl}
                      </span>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <SearchEvidenceDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        snapshot={snapshot}
      />
    </>
  )
}
