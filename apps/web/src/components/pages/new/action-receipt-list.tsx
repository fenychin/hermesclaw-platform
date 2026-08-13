"use client"

/**
 * ActionReceiptList —— ActionReceipt 物理回执列表可视化
 *
 * 功能：
 * 1. outcome=success → green CheckCircle2
 * 2. outcome=failure → red XCircle + errorCode + compensationStrategy + Retry 按钮
 * 3. 展示 connectorId、executedAt、latencyMs (durationMs)
 * 4. traceId hover tooltip 可复制
 * 5. v3.44.03-dev: 点击 Retry → POST /api/action-receipts/:receiptId/retry
 *    建立原失败回执与新执行回执的关联链（新 WorkflowRun + 新 TaskEnvelope）
 *
 * 三域归属：OpenClaw 执行域 UI Projection（§3.4 物理回执证据）
 */
import { useState } from "react"
import {
  Receipt,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  RefreshCw,
  Copy,
  Check,
  Clock,
  Server,
  Shield,
  ArrowRight,
  ExternalLink,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { EmptyState } from "@/components/common/empty-state"
import {
  useActionReceipts,
  useRetryReceipt,
  type ActionReceiptItem,
  type RetryReceiptResult,
} from "@/hooks/use-action-receipts"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

// ==============================
// 子组件：TraceIdBadge
// ==============================

function TraceIdBadge({ traceId }: { traceId: string | null }) {
  const [copied, setCopied] = useState(false)

  if (!traceId) {
    return <span className="text-[9px] text-hint italic">无 traceId</span>
  }

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      navigator.clipboard.writeText(traceId)
      setCopied(true)
      toast.success("traceId 已复制")
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("复制失败")
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={traceId}
      className="inline-flex items-center gap-0.5 text-[9px] font-mono text-hint hover:text-brand transition-colors"
    >
      {copied ? <Check className="size-2.5" /> : <Copy className="size-2.5" />}
      <span className="truncate max-w-[100px]">{traceId.slice(0, 16)}…</span>
    </button>
  )
}

// ==============================
// 子组件：ReceiptCard
// ==============================

interface ReceiptCardProps {
  receipt: ActionReceiptItem
  onRetry: (receipt: ActionReceiptItem) => void
  retrying: boolean
}

function ReceiptCard({ receipt, onRetry, retrying }: ReceiptCardProps) {
  const isFailure = receipt.outcome === "failure"
  const timeStr = new Date(receipt.executedAt).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })

  return (
    <div
      className={cn(
        "rounded-lg border bg-card p-3 transition-all",
        isFailure
          ? "border-red-500/30 bg-red-500/5"
          : "border-border hover:border-emerald-500/30",
      )}
    >
      {/* 头部行 */}
      <div className="flex items-start gap-2">
        {/* outcome 图标 */}
        <div className="shrink-0 mt-0.5">
          {isFailure ? (
            <XCircle className="size-4 text-red-600" />
          ) : (
            <CheckCircle2 className="size-4 text-emerald-600" />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge
              variant="outline"
              className={cn(
                "text-[9px]",
                isFailure
                  ? "border-red-500/40 text-red-600 bg-red-500/5"
                  : "border-emerald-500/40 text-emerald-600 bg-emerald-500/5",
              )}
            >
              {isFailure ? "失败" : "成功"}
            </Badge>
            <span className="text-[10px] text-foreground font-mono truncate">
              {receipt.connectorId}
            </span>
            {receipt.errorCode && (
              <Badge
                variant="outline"
                className="text-[9px] border-red-500/40 text-red-600 bg-red-500/5 font-mono"
              >
                {receipt.errorCode}
              </Badge>
            )}
          </div>

          {/* failureReason */}
          {isFailure && receipt.failureReason && (
            <p className="text-[10px] text-red-700 mt-1 line-clamp-2">
              {receipt.failureReason}
            </p>
          )}

          {/* 元数据行 */}
          <div className="flex items-center gap-3 mt-1.5 text-[9px] text-hint">
            <span className="inline-flex items-center gap-0.5">
              <Server className="size-2.5" />
              {receipt.connectorId}
            </span>
            <span className="inline-flex items-center gap-0.5">
              <Clock className="size-2.5" />
              {timeStr}
            </span>
            {receipt.durationMs !== null && (
              <span className="inline-flex items-center gap-0.5">
                <Clock className="size-2.5" />
                {receipt.durationMs}ms
              </span>
            )}
          </div>

          {/* 补偿策略 */}
          {isFailure && receipt.compensationStrategy && (
            <div className="mt-1.5 flex items-start gap-1 rounded bg-amber-500/5 border border-amber-500/20 p-1.5">
              <Shield className="size-2.5 text-amber-600 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-[9px] text-amber-700 font-medium">
                  补偿策略
                </p>
                <p className="text-[9px] text-hint font-mono break-all">
                  {receipt.compensationStrategy}
                </p>
              </div>
            </div>
          )}

          {/* traceId + Retry 按钮 */}
          <div className="flex items-center gap-2 mt-2 pt-1.5 border-t border-border/50">
            <TraceIdBadge traceId={receipt.traceId} />
            <span className="text-[9px] text-hint font-mono ml-auto">
              {receipt.receiptId.slice(0, 16)}…
            </span>
            {isFailure && receipt.retryable && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onRetry(receipt)}
                disabled={retrying}
                className="h-6 px-2 text-[10px]"
              >
                {retrying ? (
                  <Loader2 className="size-2.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-2.5" />
                )}
                Retry
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ==============================
// 主组件
// ==============================

interface ActionReceiptListProps {
  workflowRunId: string
  /** 是否启用轮询（WorkflowRun 终态时关闭） */
  pollingEnabled?: boolean
}

export function ActionReceiptList({
  workflowRunId,
  pollingEnabled = true,
}: ActionReceiptListProps) {
  const { data: receipts, isLoading, error, refetch } = useActionReceipts(
    workflowRunId,
    { enabled: pollingEnabled },
  )
  const retryMutation = useRetryReceipt()
  const [lastRetryResult, setLastRetryResult] = useState<RetryReceiptResult | null>(null)

  async function handleRetry(receipt: ActionReceiptItem) {
    setLastRetryResult(null)
    try {
      // v3.44.03-dev: 通过 receiptId 创建新 TaskEnvelope + 新 WorkflowRun
      // 不直接重试 rollback（Receipt 与 Rollback 是不同资源）
      const result = await retryMutation.mutateAsync(receipt.receiptId)
      setLastRetryResult(result)
      const isPending = result.status === "pending_approval"
      toast.success(isPending ? "重试已提交（待审批）" : "重试已派发", {
        description: `新 runId: ${result.newWorkflowRunId.slice(0, 16)}…`,
      })
    } catch (err) {
      toast.error("重试失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ==============================
  // 渲染
  // ==============================

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <SkeletonCard key={i} variant="card" />
        ))}
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
        <div>
          <p className="text-sm text-destructive font-medium">加载回执失败</p>
          <p className="text-xs text-muted-foreground mt-1">
            {error instanceof Error ? error.message : "未知错误"}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => refetch()}
          >
            <RefreshCw className="size-3" />
            重试
          </Button>
        </div>
      </div>
    )
  }

  const list = receipts ?? []
  const successCount = list.filter((r) => r.outcome === "success").length
  const failureCount = list.filter((r) => r.outcome === "failure").length

  return (
    <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
      {/* 头部 */}
      <div className="flex items-center gap-2 flex-wrap">
        <Receipt className="size-4 text-brand" />
        <h3 className="text-sm font-semibold">动作回执</h3>
        <Badge variant="outline" className="text-[9px]">
          共 {list.length}
        </Badge>
        {successCount > 0 && (
          <Badge
            variant="outline"
            className="text-[9px] border-emerald-500/40 text-emerald-600 bg-emerald-500/5"
          >
            <CheckCircle2 className="size-2.5 mr-0.5" />
            {successCount} 成功
          </Badge>
        )}
        {failureCount > 0 && (
          <Badge
            variant="outline"
            className="text-[9px] border-red-500/40 text-red-600 bg-red-500/5"
          >
            <XCircle className="size-2.5 mr-0.5" />
            {failureCount} 失败
          </Badge>
        )}
        {pollingEnabled && (
          <Loader2 className="size-3 text-brand animate-spin ml-auto" />
        )}
      </div>

      {/* 回执列表 */}
      {list.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title="暂无回执"
          description="工作流执行产生物理写操作后，回执将在此显示"
        />
      ) : (
        <div className="space-y-2">
          {list.map((receipt) => (
            <ReceiptCard
              key={receipt.id}
              receipt={receipt}
              onRetry={handleRetry}
              retrying={
                retryMutation.isPending &&
                retryMutation.variables === receipt.receiptId
              }
            />
          ))}
        </div>
      )}

      {/* 重试结果：原失败回执 → 新 WorkflowRun 关联链 */}
      {lastRetryResult && (
        <div
          className={cn(
            "rounded-md border p-2.5 space-y-1.5",
            lastRetryResult.status === "pending_approval"
              ? "bg-amber-500/5 border-amber-500/30"
              : "bg-emerald-500/5 border-emerald-500/20",
          )}
        >
          <div className="flex items-start gap-2">
            {lastRetryResult.status === "pending_approval" ? (
              <Shield className="size-3.5 text-amber-600 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5 min-w-0 flex-1">
              <p
                className={cn(
                  "text-[10px] font-medium",
                  lastRetryResult.status === "pending_approval"
                    ? "text-amber-700"
                    : "text-emerald-700",
                )}
              >
                {lastRetryResult.status === "pending_approval"
                  ? "重试已提交（待审批放行）"
                  : "重试已派发（新 WorkflowRun 已创建）"}
              </p>

              {/* 关联链：原 Receipt → 新 WorkflowRun */}
              <div className="flex items-center gap-1 flex-wrap text-[9px] font-mono text-hint">
                <span className="truncate max-w-[120px]" title={lastRetryResult.originalReceiptId}>
                  {lastRetryResult.originalReceiptId.slice(0, 16)}…
                </span>
                <ArrowRight className="size-2.5 text-brand" />
                <span className="truncate max-w-[140px] text-foreground" title={lastRetryResult.newWorkflowRunId}>
                  {lastRetryResult.newWorkflowRunId}
                </span>
                <a
                  href={`/workspace/workflow-runs/${lastRetryResult.newWorkflowRunId}`}
                  className="inline-flex items-center gap-0.5 text-brand hover:text-brand/80 transition-colors"
                  title="跳转到新 WorkflowRun 详情"
                >
                  <ExternalLink className="size-2.5" />
                </a>
              </div>

              {/* 审批检查点 */}
              {lastRetryResult.status === "pending_approval" &&
                lastRetryResult.approvalCheckpointId && (
                  <div className="flex items-center gap-1 text-[9px] text-amber-700 font-mono">
                    <Shield className="size-2.5" />
                    <span className="truncate max-w-[200px]" title={lastRetryResult.approvalCheckpointId}>
                      checkpoint: {lastRetryResult.approvalCheckpointId}
                    </span>
                  </div>
                )}

              {/* 新 TaskEnvelope 元数据 */}
              <div className="flex items-center gap-3 text-[9px] text-hint font-mono">
                <span title={lastRetryResult.newTaskId}>
                  task: {lastRetryResult.newTaskId.slice(0, 20)}…
                </span>
                <span title={lastRetryResult.newIdempotencyKey}>
                  idem: {lastRetryResult.newIdempotencyKey.slice(0, 16)}…
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
