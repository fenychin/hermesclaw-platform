/**
 * /settings/audit/receipts —— workspace 全局 ActionReceipt 可视化面板（§L.12 批次 C P2.2）
 *
 * 数据源：GET /api/receipts
 * 三域归属：OpenClaw Execution Runtime（回执可视化）
 */
"use client"

import { useEffect, useState } from "react"
import {
  Receipt,
  Loader2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Hash,
  Clock,
  Hash as HashIcon,
  ServerCrash,
  Database,
} from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { EmptyState } from "@/components/common/empty-state"
import { PageTransition } from "@/components/common/PageTransition"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { toast } from "sonner"

interface EnrichedReceipt {
  receiptId: string
  receiptHash: string | null
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: "success" | "failure"
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable: boolean
  durationMs?: number
  compensationStrategy?: string
  version: string
  createdAt: string
}

export default function ReceiptsAuditPage() {
  const [receipts, setReceipts] = useState<EnrichedReceipt[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [outcomeFilter, setOutcomeFilter] = useState<"" | "success" | "failure">("")

  async function fetchReceipts() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/receipts?limit=100")
      const json = await res.json()
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message ?? json.message ?? "加载失败")
      }
      setReceipts(json.data?.receipts ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchReceipts()
  }, [])

  // 统计数据
  const stats = {
    total: receipts.length,
    success: receipts.filter((r) => r.outcome === "success").length,
    failure: receipts.filter((r) => r.outcome === "failure").length,
    retryable: receipts.filter((r) => r.retryable).length,
  }

  const filtered = outcomeFilter
    ? receipts.filter((r) => r.outcome === outcomeFilter)
    : receipts

  function copyHash(hash: string | null) {
    if (!hash) return
    navigator.clipboard.writeText(hash).then(
      () => toast.success("已复制 receiptHash"),
      () => toast.error("复制失败"),
    )
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」—— max-w-7xl 居中 + py-6 px-6 留白 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <div className="flex items-center justify-between">
          <PageHeader
            title="ActionReceipt 可视化"
            description="连接器执行回执（OpenClaw Execution Runtime 真相源）"
          />
          <Button variant="outline" size="sm" onClick={fetchReceipts} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            刷新
          </Button>
        </div>

        {/* 统计 */}
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="回执总数" value={stats.total} icon={Receipt} color="text-foreground" />
          <StatCard
            label="成功"
            value={stats.success}
            icon={CheckCircle2}
            color="text-emerald-500"
            bg="bg-emerald-500/10"
          />
          <StatCard
            label="失败"
            value={stats.failure}
            icon={XCircle}
            color="text-rose-500"
            bg="bg-rose-500/10"
          />
          <StatCard
            label="可重试"
            value={stats.retryable}
            icon={RefreshCw}
            color="text-amber-500"
            bg="bg-amber-500/10"
          />
        </div>

        {/* Filter */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">结果：</span>
          {(["", "success", "failure"] as const).map((o) => (
            <button
              key={o || "all"}
              onClick={() => setOutcomeFilter(o)}
              className={cn(
                "px-3 h-7 rounded-md border text-[10px] font-medium transition-colors",
                outcomeFilter === o
                  ? "bg-brand text-white border-brand"
                  : "bg-background border-border hover:bg-accent",
              )}
            >
              {o === "" ? "全部" : o === "success" ? "成功" : "失败"}
            </button>
          ))}
        </div>

        {/* 错误 */}
        {error && (
          <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
            <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
            <div>
              <p className="text-sm text-destructive font-medium">加载失败</p>
              <p className="text-xs text-muted-foreground mt-1">{error}</p>
            </div>
          </div>
        )}

        {/* 加载 */}
        {loading && (
          <div className="space-y-3">
            <SkeletonCard variant="card" />
            <SkeletonCard variant="card" />
            <SkeletonCard variant="card" />
          </div>
        )}

        {/* 列表 */}
        {!loading && !error && filtered.length === 0 && (
          <EmptyState
            icon={Receipt}
            title={outcomeFilter ? `未找到 ${outcomeFilter === "success" ? "成功" : "失败"}回执` : "暂无回执"}
            description="连接器执行后会自动生成 ActionReceipt"
          />
        )}

        {!loading && !error && filtered.length > 0 && (
          <div className="space-y-2">
            {filtered.map((r) => (
              <div
                key={r.receiptId}
                className={cn(
                  "rounded-xl border bg-card p-3 transition-colors",
                  r.outcome === "success"
                    ? "border-border hover:border-emerald-500/30"
                    : "border-rose-500/30 bg-rose-500/5",
                )}
              >
                <div className="flex items-start gap-3">
                  {/* 状态图标 */}
                  <div
                    className={cn(
                      "shrink-0 size-9 rounded-lg flex items-center justify-center",
                      r.outcome === "success" ? "bg-emerald-500/10" : "bg-rose-500/10",
                    )}
                  >
                    {r.outcome === "success" ? (
                      <CheckCircle2 className="size-4 text-emerald-500" />
                    ) : (
                      <XCircle className="size-4 text-rose-500" />
                    )}
                  </div>

                  {/* 内容 */}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    {/* 第一行：连接器 + outcome + retryable */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <Database className="size-3 text-muted-foreground shrink-0" />
                      <span className="text-sm font-semibold text-foreground">{r.connectorId}</span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          r.outcome === "success"
                            ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
                            : "bg-rose-500/10 text-rose-600 border-rose-500/20",
                        )}
                      >
                        {r.outcome === "success" ? "成功" : "失败"}
                      </Badge>
                      {r.retryable && (
                        <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-600 border-amber-500/20">
                          可重试
                        </Badge>
                      )}
                      {r.durationMs !== undefined && (
                        <span className="text-[10px] text-hint">
                          <Clock className="inline size-2.5 mr-0.5" />
                          {r.durationMs}ms
                        </span>
                      )}
                    </div>

                    {/* 第二行：失败原因（如果有） */}
                    {r.outcome === "failure" && r.failureReason && (
                      <div className="flex items-start gap-1.5 text-xs text-rose-600">
                        <ServerCrash className="size-3 shrink-0 mt-0.5" />
                        <span>{r.failureReason}</span>
                        {r.errorCode && (
                          <Badge variant="outline" className="text-[9px] ml-1">
                            {r.errorCode}
                          </Badge>
                        )}
                      </div>
                    )}

                    {/* 第三行：元数据 */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-hint">
                      <span className="inline-flex items-center gap-1">
                        <HashIcon className="size-2.5" />
                        task: <code className="text-foreground/70">{r.taskId}</code>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <HashIcon className="size-2.5" />
                        run: <code className="text-foreground/70">{r.workflowRunId}</code>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <HashIcon className="size-2.5" />
                        idem: <code className="text-foreground/70">{r.idempotencyKey}</code>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-2.5" />
                        {new Date(r.executedAt).toLocaleString("zh-CN")}
                      </span>
                    </div>

                    {/* 第四行：receiptHash（可点击复制） */}
                    {r.receiptHash && (
                      <button
                        onClick={() => copyHash(r.receiptHash)}
                        className="inline-flex items-center gap-1 text-[10px] text-hint hover:text-foreground transition-colors"
                        title="点击复制 receiptHash"
                      >
                        <Hash className="size-2.5" />
                        <code className="font-mono">{r.receiptHash}</code>
                        <span className="text-hint/60">点击复制</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 治理说明 */}
        <div className="rounded-xl border border-border/50 bg-accent/20 p-3 text-[10px] text-muted-foreground">
          <p>
            <strong className="text-foreground">三域归属</strong>：OpenClaw Execution Runtime ·
            <strong className="text-foreground ml-2">证据链</strong>：receiptHash = SHA-256(receiptId+taskId+workflowRunId+connectorId+outcome+executedAt) ·
            <strong className="text-foreground ml-2">治理</strong>：AGENTS.md §3.4 幂等 · §6.2 审计
          </p>
        </div>
      </div>
    </PageTransition>
  )
}

function StatCard({
  label,
  value,
  icon: Icon,
  color,
  bg,
}: {
  label: string
  value: number
  icon: React.ComponentType<{ className?: string }>
  color: string
  bg?: string
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</span>
        <div className={cn("size-7 rounded-md flex items-center justify-center", bg ?? "bg-accent/40")}>
          <Icon className={cn("size-3.5", color)} />
        </div>
      </div>
      <p className={cn("text-xl font-bold mt-1.5", color)}>{value}</p>
    </div>
  )
}
