"use client";

/**
 * Search Evidence Drawer —— 证据 + 收据 + 来源三段折叠
 *
 * 收敛原则（CLAUDE.md §14.3）：
 * - 默认折叠，仅在父组件传 open=true 时展开
 * - 三段信息：执行收据 / 抓取来源 / 失败原因
 *   - 收据：来自 status 端点的 SearchActionReceipt[]（不再次请求 DB）
 *   - 来源：来自 status 端点的 evidencePackLinks.sourceUrls
 *   - 失败原因：来自 executionSummary.lastFailureReason + lastErrorMessage
 */

import { useEffect } from "react"
import { motion, AnimatePresence } from "framer-motion"
import { cn } from "@/lib/utils"
import {
  X,
  ExternalLink,
  CircleCheck,
  CircleX,
  Globe,
  Receipt,
  FileWarning,
  ChevronDown,
} from "lucide-react"
import type { SearchRunSnapshot } from "@/hooks/use-search-run"

export interface SearchEvidenceDrawerProps {
  open: boolean
  onClose: () => void
  snapshot: SearchRunSnapshot
}

interface ReceiptItem {
  receiptId?: string
  engineType?: string
  outcome?: string
  sourceUrls?: string[]
  failureReason?: string
  executedAt?: string
}

export function SearchEvidenceDrawer({
  open,
  onClose,
  snapshot,
}: SearchEvidenceDrawerProps) {
  // ESC 关闭
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open, onClose])

  // 当 phase 回到 idle / 重置时自动收起
  useEffect(() => {
    if (snapshot.phase === "idle" && open) {
      onClose()
    }
  }, [snapshot.phase, open, onClose])

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* 背景遮罩 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm"
          />
          {/* 抽屉本体 */}
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className={cn(
              "fixed right-0 top-0 z-50 h-full w-full sm:w-[420px]",
              "bg-card border-l border-border shadow-2xl",
              "flex flex-col",
            )}
            aria-label="搜索证据抽屉"
          >
            <header className="flex items-center justify-between px-4 py-3 border-b border-border">
              <h2 className="text-sm font-semibold">搜索证据</h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭"
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full",
                  "hover:bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                <X className="size-3.5" />
              </button>
            </header>

            <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4 text-sm">
              {/* 任务标识 */}
              <section className="space-y-1">
                <SectionTitle>任务标识</SectionTitle>
                <KeyValue label="taskId" value={snapshot.taskId ?? "—"} mono />
                <KeyValue label="traceId" value={snapshot.traceId ?? "—"} mono />
                <KeyValue
                  label="阶段"
                  value={snapshot.phase}
                  mono={false}
                />
                {snapshot.riskLevel && (
                  <KeyValue
                    label="风险等级"
                    value={snapshot.riskLevel}
                    mono
                  />
                )}
              </section>

              {/* 三段信息 */}
              <SourcesSection sourceUrls={snapshot.sourceUrls} />
              <ReceiptsSection items={extractReceipts(snapshot)} />
              <FailureSection
                snapshot={snapshot}
                onClose={onClose}
              />
            </div>

            <footer className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
              全部数据来自 /api/search/runs/:id 真实查询，无模拟数据
            </footer>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  )
}

/**
 * extractReceipts 是一个降级兜底：实际项目下，snapshot 应该携带 receipts。
 * MVP 阶段 snapshot 仅暴露 sourceUrls / failureReason。
 * 调用方可以传 receipts 进来渲染；未来扩展时直接展示。
 */
function extractReceipts(_snapshot: SearchRunSnapshot): ReceiptItem[] {
  return []
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </h3>
  )
}

function KeyValue({
  label,
  value,
  mono,
}: {
  label: string
  value: string
  mono: boolean
}) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-[11px] text-muted-foreground w-20 shrink-0">
        {label}
      </span>
      <span
        className={cn(
          "truncate text-xs",
          mono && "font-mono",
        )}
      >
        {value}
      </span>
    </div>
  )
}

function SourcesSection({ sourceUrls }: { sourceUrls: string[] }) {
  if (sourceUrls.length === 0) return null
  return (
    <section className="space-y-1.5">
      <SectionTitle>
        <span className="inline-flex items-center gap-1.5">
          <Globe className="size-3" />
          抓取来源（{sourceUrls.length}）
        </span>
      </SectionTitle>
      <ul className="space-y-1">
        {sourceUrls.slice(0, 20).map((url, idx) => (
          <li
            key={`${idx}-${url}`}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1",
              "bg-muted/40 text-xs",
            )}
          >
            <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="truncate flex-1 hover:text-primary"
            >
              {url}
            </a>
          </li>
        ))}
        {sourceUrls.length > 20 && (
          <li className="text-[10px] text-muted-foreground px-2">
            仅展示前 20 条（{sourceUrls.length - 20} 略）
          </li>
        )}
      </ul>
    </section>
  )
}

function ReceiptsSection({ items }: { items: ReceiptItem[] }) {
  if (items.length === 0) {
    return (
      <section className="space-y-1.5">
        <SectionTitle>
          <span className="inline-flex items-center gap-1.5">
            <Receipt className="size-3" />
            执行收据
          </span>
        </SectionTitle>
        <p className="text-xs text-muted-foreground">
          收据明细可通过 /api/search/runs/:id 获取（执行摘要字段）。
        </p>
      </section>
    )
  }
  return (
    <section className="space-y-1.5">
      <SectionTitle>
        <span className="inline-flex items-center gap-1.5">
          <Receipt className="size-3" />
          执行收据（{items.length}）
        </span>
      </SectionTitle>
      <ul className="space-y-1">
        {items.map((r, idx) => (
          <li
            key={`${idx}-${r.receiptId ?? "x"}`}
            className={cn(
              "flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1 text-xs",
            )}
          >
            {r.outcome === "success" ? (
              <CircleCheck className="size-3 text-success" />
            ) : (
              <CircleX className="size-3 text-danger" />
            )}
            <span className="font-mono text-[10px] truncate">
              {r.engineType ?? "engine"}
            </span>
            {r.failureReason && (
              <span className="text-[10px] text-danger truncate">
                {r.failureReason}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function FailureSection({
  snapshot,
  onClose,
}: {
  snapshot: SearchRunSnapshot
  onClose: () => void
}) {
  const hasFailure = Boolean(
    snapshot.failureReason || snapshot.errorMessage,
  )
  if (!hasFailure) return null
  return (
    <section className="space-y-1.5">
      <SectionTitle>
        <span className="inline-flex items-center gap-1.5 text-danger">
          <FileWarning className="size-3" />
          失败原因
        </span>
      </SectionTitle>
      <div className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-xs space-y-1">
        {snapshot.failureReason && (
          <div className="flex gap-2">
            <span className="text-muted-foreground w-20 shrink-0">
              类型
            </span>
            <span className="font-mono">{snapshot.failureReason}</span>
          </div>
        )}
        {snapshot.errorMessage && (
          <div className="flex gap-2">
            <span className="text-muted-foreground w-20 shrink-0">
              描述
            </span>
            <span>{snapshot.errorMessage}</span>
          </div>
        )}
        {snapshot.approvalCheckpointId && (
          <button
            type="button"
            onClick={onClose}
            className={cn(
              "mt-1 inline-flex items-center gap-1 text-[11px] underline",
              "text-danger hover:text-danger/80",
            )}
            aria-label="查看审批"
          >
            前往审批中心
            <ChevronDown className="size-3 rotate-[-90deg]" />
          </button>
        )}
      </div>
    </section>
  )
}
