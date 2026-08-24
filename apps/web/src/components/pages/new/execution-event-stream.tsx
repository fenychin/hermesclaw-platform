"use client"

/**
 * ExecutionEventStream —— SSE/WebSocket 执行事件流可视化
 *
 * 功能：
 * 1. 按时间倒序展示 event cards
 * 2. 每条显示：eventType badge、status chip（running/completed/error）、summary、traceId（hover tooltip）
 * 3. running 状态显示 Loader2 动画
 * 4. 展示连接状态（connected/reconnecting/fallback-polling）
 * 5. 展示 WorkflowRun 治理元数据（automationLevel/riskLevel/approvalStatus）
 *
 * 三域归属：OpenClaw 执行域 UI Projection（§3.2 Execution Truth Source 可见性）
 */
import { useMemo, useState } from "react"
import {
  Activity,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Radio,
  Copy,
  Check,
  Zap,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { useSessionStore } from "@/stores/session-store"
import type { EventStreamStatus } from "@/stores/session-store"
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

// ==============================
// 常量
// ==============================

const EVENT_TYPE_META: Record<string, { color: string; bg: string; icon?: string }> = {
  "workflow.started": { color: "text-blue-700", bg: "bg-blue-500/10 border-blue-500/30" },
  "workflow.completed": { color: "text-emerald-700", bg: "bg-emerald-500/10 border-emerald-500/30" },
  "workflow.failed": { color: "text-red-700", bg: "bg-red-500/10 border-red-500/30" },
  "step.started": { color: "text-blue-700", bg: "bg-blue-500/10 border-blue-500/20" },
  "step.completed": { color: "text-emerald-700", bg: "bg-emerald-500/10 border-emerald-500/20" },
  "step.failed": { color: "text-red-700", bg: "bg-red-500/10 border-red-500/20" },
  "connector.called": { color: "text-purple-700", bg: "bg-purple-500/10 border-purple-500/20" },
  "connector.responded": { color: "text-purple-700", bg: "bg-purple-500/10 border-purple-500/20" },
  "human.required": { color: "text-amber-700", bg: "bg-amber-500/10 border-amber-500/30" },
}

const STATUS_META: Record<
  string,
  { color: string; bg: string; label: string; spinning?: boolean }
> = {
  pending: { color: "text-hint", bg: "bg-hint/10", label: "等待" },
  running: { color: "text-blue-700", bg: "bg-blue-500/10", label: "运行中", spinning: true },
  completed: { color: "text-emerald-700", bg: "bg-emerald-500/10", label: "完成" },
  failed: { color: "text-red-700", bg: "bg-red-500/10", label: "失败" },
  cancelled: { color: "text-hint", bg: "bg-hint/10", label: "已取消" },
  retrying: { color: "text-amber-700", bg: "bg-amber-500/10", label: "重试中", spinning: true },
  progress: { color: "text-blue-700", bg: "bg-blue-500/10", label: "进行中", spinning: true },
}

const CONNECTION_META: Record<
  EventStreamStatus,
  { color: string; label: string; pulse?: boolean }
> = {
  connected: { color: "text-emerald-600", label: "已连接", pulse: true },
  connecting: { color: "text-blue-600", label: "连接中" },
  reconnecting: { color: "text-amber-600", label: "重连中" },
  "fallback-polling": { color: "text-amber-600", label: "轮询模式" },
  disconnected: { color: "text-red-600", label: "已断开" },
  idle: { color: "text-hint", label: "空闲" },
}

// ==============================
// WorkflowRun 治理元数据（从 envelopeSnapshot 推断）
// ==============================

interface WorkflowRunGovernance {
  automationLevel?: string
  riskLevel?: string
  approvalStatus?: string
}

// ==============================
// 子组件：TraceIdBadge
// ==============================

function TraceIdBadge({ traceId }: { traceId?: string }) {
  const [copied, setCopied] = useState(false)

  if (!traceId) return null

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
      <span className="truncate max-w-[80px]">{traceId.slice(0, 12)}…</span>
    </button>
  )
}

// ==============================
// 子组件：EventCard
// ==============================

function EventCard({ event }: { event: ExecutionEvent }) {
  const timeStr = new Date(event.timestamp).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })

  const typeMeta = EVENT_TYPE_META[event.eventType] ?? {
    color: "text-hint",
    bg: "bg-accent/30",
  }
  const statusMeta = STATUS_META[event.status] ?? STATUS_META.pending

  // summary 从 payload 提取
  const summary =
    (event.payload?.summary as string) ||
    (event.payload?.message as string) ||
    (event.payload?.stepName as string) ||
    event.eventType

  // errorMessage / traceId / durationMs 从 payload 提取（ExecutionEvent 顶层无这些字段）
  const errorMessage =
    (event.payload?.errorMessage as string) ||
    (event.payload?.error as string) ||
    undefined
  const traceId = (event.payload?.traceId as string) || undefined
  const durationMs = (event.payload?.durationMs as number) || undefined

  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-2.5 text-xs">
      {/* 状态指示器 */}
      <div className="shrink-0 mt-0.5">
        {statusMeta.spinning ? (
          <Loader2 className={cn("size-3.5 animate-spin", statusMeta.color)} />
        ) : event.status === "completed" ? (
          <CheckCircle2 className="size-3.5 text-emerald-600" />
        ) : event.status === "failed" ? (
          <XCircle className="size-3.5 text-red-600" />
        ) : (
          <div className={cn("size-2 rounded-full", statusMeta.bg)} />
        )}
      </div>

      {/* 内容 */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Badge
            variant="outline"
            className={cn("text-[9px] font-mono", typeMeta.bg, typeMeta.color)}
          >
            {event.eventType}
          </Badge>
          <Badge
            variant="outline"
            className={cn("text-[9px]", statusMeta.bg, statusMeta.color)}
          >
            {statusMeta.label}
          </Badge>
          {event.connectorId && (
            <span className="text-[9px] text-hint font-mono">
              {event.connectorId}
            </span>
          )}
          <span className="text-[9px] text-hint ml-auto">{timeStr}</span>
        </div>
        <p className="text-foreground mt-1 truncate">{summary}</p>
        {errorMessage && (
          <p className="text-[10px] text-red-600 mt-0.5 truncate">
            {errorMessage}
          </p>
        )}
        <div className="flex items-center gap-2 mt-1">
          <TraceIdBadge traceId={traceId} />
          {durationMs !== undefined && durationMs > 0 && (
            <span className="text-[9px] text-hint">
              {durationMs}ms
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

// ==============================
// 主组件
// ==============================

interface ExecutionEventStreamProps {
  /** 任务 ID（用于 useExecutionEvents 建立 WS 连接） */
  taskId: string | null
  /** 工作流运行 ID（用于过滤事件 + 轮询降级） */
  workflowRunId?: string
  /** WorkflowRun 治理元数据（从 envelopeSnapshot 提取） */
  governance?: WorkflowRunGovernance
}

export function ExecutionEventStream({
  taskId,
  workflowRunId,
  governance,
}: ExecutionEventStreamProps) {
  const events = useSessionStore((s) => s.executionEvents)
  const streamStatus = useSessionStore((s) => s.eventStreamStatus)

  // 按 workflowRunId 过滤 + 时间倒序
  const filteredEvents = useMemo(() => {
    let list = events
    if (workflowRunId) {
      list = list.filter((e) => e.workflowRunId === workflowRunId)
    }
    // 时间倒序（新的在上）
    return [...list].sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    )
  }, [events, workflowRunId])

  const connMeta = CONNECTION_META[streamStatus]

  return (
    <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
      {/* 头部 */}
      <div className="flex items-center gap-2 flex-wrap">
        <Activity className="size-4 text-brand" />
        <h3 className="text-sm font-semibold">执行事件流</h3>

        {/* 连接状态 */}
        <div className="flex items-center gap-1 ml-2">
          <Radio
            className={cn(
              "size-3",
              connMeta.color,
              connMeta.pulse && "animate-pulse",
            )}
          />
          <span className={cn("text-[10px] font-medium", connMeta.color)}>
            {connMeta.label}
          </span>
        </div>

        {/* 治理元数据 badges */}
        {governance?.automationLevel && (
          <Badge variant="outline" className="text-[9px] ml-auto">
            <Zap className="size-2.5 mr-0.5" />
            {governance.automationLevel}
          </Badge>
        )}
        {governance?.riskLevel && (
          <Badge
            variant="outline"
            className={cn(
              "text-[9px]",
              governance.riskLevel === "high" || governance.riskLevel === "critical"
                ? "border-red-500/40 text-red-600 bg-red-500/5"
                : governance.riskLevel === "medium"
                  ? "border-amber-500/40 text-amber-600 bg-amber-500/5"
                  : "",
            )}
          >
            {governance.riskLevel}
          </Badge>
        )}
        {governance?.approvalStatus && (
          <Badge
            variant="outline"
            className={cn(
              "text-[9px]",
              governance.approvalStatus === "pending"
                ? "border-amber-500/40 text-amber-600 bg-amber-500/5"
                : governance.approvalStatus === "approved"
                  ? "border-emerald-500/40 text-emerald-600 bg-emerald-500/5"
                  : "",
            )}
          >
            {governance.approvalStatus}
          </Badge>
        )}
      </div>

      {/* 事件列表 */}
      <div className="space-y-1.5 max-h-[400px] overflow-y-auto">
        {filteredEvents.length === 0 ? (
          <div className="flex items-center gap-2 text-hint text-xs py-6 justify-center">
            {streamStatus === "connected" || streamStatus === "fallback-polling" ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                等待事件…
              </>
            ) : (
              <>
                <AlertCircle className="size-3" />
                无事件（{connMeta.label}）
              </>
            )}
          </div>
        ) : (
          filteredEvents.map((event) => (
            <EventCard key={event.eventId} event={event} />
          ))
        )}
      </div>

      {/* 底部统计 */}
      {filteredEvents.length > 0 && (
        <div className="flex items-center gap-3 text-[9px] text-hint pt-2 border-t border-border/50">
          <span>共 {filteredEvents.length} 条事件</span>
          <span>
            成功 {filteredEvents.filter((e) => e.status === "completed").length}
          </span>
          <span>
            失败 {filteredEvents.filter((e) => e.status === "failed").length}
          </span>
          {taskId && (
            <span className="font-mono ml-auto truncate">
              task: {taskId.slice(0, 16)}…
            </span>
          )}
        </div>
      )}
    </div>
  )
}
