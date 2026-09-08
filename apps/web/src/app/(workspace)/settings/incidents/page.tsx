/**
 * /settings/incidents —— Runtime Incident 列表（M9 任务 5）
 *
 * 展示三类事件分类的 Incident 记录：
 * - 自动可恢复故障（A 类）：心跳超时/进程崩溃 → 自动 fallback
 * - 需要人工介入（B 类）：连续 fallback 失败 → 报警不自动
 * - 资源边界（C 类）：跨 workspace / 高成本 provider → 需审批
 *
 * 数据源：GET /api/runtime/incidents（Prisma RuntimeIncident 表）
 *
 * @module apps/web
 */

"use client"

import { useState, useMemo } from "react"
import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertTriangle,
  AlertOctagon,
  RefreshCw,
  Activity,
  Zap,
  ChevronDown,
  ChevronUp,
  Server,
  CheckCircle2,
  XCircle,
  Clock,
  RotateCcw,
  Webhook,
  type LucideIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { useUser } from "@/hooks/use-user"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"

interface IncidentRecord {
  incidentId: string
  runtimeId: string
  workspaceId: string
  type: string
  severity: string
  reason: string
  status: string
  alarmChannel: string | null
  alarmSentAt: string | null
  fallbackStrategy: string | null
  fallbackProviderId: string | null
  switchResult: unknown
  relatedLeaseId: string | null
  relatedCheckpointId: string | null
  resolvedBy: string | null
  resolution: string | null
  resolvedAt: string | null
  openedAt: string
}

const SEVERITY_META: Record<string, { label: string; color: string; icon: LucideIcon }> = {
  low: { label: "LOW", color: "bg-success/10 text-success border-success/20", icon: Activity },
  medium: { label: "MEDIUM", color: "bg-warning/10 text-warning border-warning/20", icon: Activity },
  high: { label: "HIGH", color: "bg-danger/10 text-danger border-danger/20", icon: AlertTriangle },
  critical: {
    label: "CRITICAL",
    color: "bg-danger/20 text-danger border-danger/40",
    icon: AlertOctagon,
  },
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  open: { label: "处理中", color: "bg-warning/15 text-warning border-warning/30" },
  auto_resolved: { label: "自动恢复", color: "bg-success/15 text-success border-success/30" },
  escalated: { label: "升级中", color: "bg-danger/15 text-danger border-danger/30" },
  resolved: { label: "已解决", color: "bg-info/15 text-info border-info/30" },
  false_positive: { label: "误报", color: "bg-muted text-muted-foreground border-border" },
}

const TYPE_LABEL: Record<string, string> = {
  heartbeat_timeout: "心跳超时",
  process_crash: "进程崩溃",
  health_check_failed: "健康检查失败",
  fallback_failed: "Fallback 失败",
  resource_boundary: "资源边界",
  manual: "手动记录",
}

export default function IncidentsPage() {
  // 2026-09-08 蓝端修复：workspaceId 改从 useUser Zustand store 读取（AppShell 注入）。
  // 此前 useWorkspaceData().workspace.id 恒为空字符串，queryKey 永远相同且服务端查询隔离失效。
  const workspaceId = useUser((s) => s.workspaceId)

  const [severityFilter, setSeverityFilter] = useState<"all" | "low" | "medium" | "high" | "critical">(
    "all",
  )
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all")
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // 服务端时间基准 - 避免 hydration mismatch：所有"X 分钟前"都用服务端计算
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => { setNow(Date.now()) }, [])

  const { data, isLoading, refetch, error } = useQuery({
    queryKey: ["incidents", workspaceId, severityFilter, statusFilter],
    queryFn: async () => {
      const params = new URLSearchParams({ workspaceId, limit: "100" })
      if (severityFilter !== "all") params.set("severity", severityFilter)
      if (statusFilter === "open") params.set("status", "open")
      else if (statusFilter === "resolved")
        params.set("status", "auto_resolved")
      const resp = await fetchWithWorkspace(`/api/runtime/incidents?${params.toString()}`)
      if (!resp.ok) throw new Error("加载失败")
      const json = await resp.json()
      return json.data as { incidents: IncidentRecord[]; total: number }
    },
    enabled: !!workspaceId,
    refetchInterval: 15_000,
  })

  const incidents = useMemo(() => data?.incidents ?? [], [data])
  const total = data?.total ?? 0

  const summary = useMemo(() => {
    const open = incidents.filter((i) => i.status === "open" || i.status === "escalated").length
    const critical = incidents.filter((i) => i.severity === "critical").length
    const autoResolved = incidents.filter(
      (i) => i.status === "auto_resolved",
    ).length
    return { open, critical, autoResolved, total }
  }, [incidents])

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Runtime Incident 可观测性"
          description="三类事件分类、报警与 Fallback Provider 路由的实时追踪（M9）"
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <button
            onClick={() => refetch()}
            disabled={isLoading}
          className="self-start md:self-auto flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 统计摘要 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <SummaryCard label="处理中" value={summary.open} icon={Clock} color="bg-warning/10 border-warning/30 text-warning" />
        <SummaryCard label="严重事件" value={summary.critical} icon={AlertOctagon} color="bg-danger/10 border-danger/30 text-danger" />
        <SummaryCard label="自动恢复（30 秒内）" value={summary.autoResolved} icon={CheckCircle2} color="bg-success/10 border-success/30 text-success" />
        <SummaryCard label="总数" value={summary.total} icon={Activity} color="bg-info/10 border-info/30 text-info" />
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap gap-1.5">
          {([
            { v: "all", l: "全部" },
            { v: "open", l: "处理中" },
            { v: "resolved", l: "已解决" },
          ] as const).map((t) => (
            <button
              key={t.v}
              onClick={() => setStatusFilter(t.v)}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all border",
                statusFilter === t.v
                  ? "bg-primary text-primary-foreground border-primary  font-semibold"
                  : "border-border text-muted-foreground hover:bg-accent/40",
              )}
            >
              {t.l}
            </button>
          ))}
          <div className="ml-3 flex gap-1.5 border-l border-border pl-3">
            {([
              { v: "all", l: "全严重度" },
              { v: "critical", l: "Critical" },
              { v: "high", l: "High" },
              { v: "medium", l: "Medium" },
            ] as const).map((t) => (
              <button
                key={t.v}
                onClick={() => setSeverityFilter(t.v)}
                className={cn(
                  "px-3 py-1 rounded-lg text-xs font-medium transition-all border",
                  severityFilter === t.v
                    ? "bg-accent text-foreground border-accent"
                    : "border-transparent text-muted-foreground hover:bg-accent/40",
                )}
              >
                {t.l}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 内容 */}
      {error && (
        <div className="border border-danger/30 bg-danger/5 rounded-lg p-4 text-sm text-danger">
          加载失败：{(error as Error).message}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-32 bg-accent/30 rounded-lg animate-pulse border border-border/40"
            />
          ))}
        </div>
      ) : incidents.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <Activity className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无 Incident</h3>
          <p className="text-xs text-muted-foreground mt-1">
            {statusFilter !== "all"
              ? "当前筛选条件下没有任何 Incident 记录"
              : "Runtime 运行平稳，尚未发现需要处理的异常"}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {incidents.map((i) => {
            const sevMeta = SEVERITY_META[i.severity] ?? SEVERITY_META.low
            const statusMeta = STATUS_META[i.status] ?? STATUS_META.open
            const SevIcon = sevMeta.icon
            const isExpanded = expandedId === i.incidentId
            const openedAtMs = new Date(i.openedAt).getTime()
            const elapsedMin = now ? Math.floor((now - openedAtMs) / 60_000) : 0

            return (
              <div
                key={i.incidentId}
                data-testid={`incident-${i.incidentId}`}
                className={cn(
                  "bg-card border rounded-lg p-4 space-y-3 transition-all hover:border-primary/20",
                  i.severity === "critical"
                    ? "border-danger/40"
                    : i.severity === "high"
                      ? "border-danger/20"
                      : "border-border",
                )}
              >
                {/* 头部 */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <SevIcon
                      className={cn(
                        "size-4 shrink-0",
                        i.severity === "critical" || i.severity === "high"
                          ? "text-danger"
                          : "text-warning",
                      )}
                    />
                    <span className="font-mono font-bold text-xs truncate">{i.incidentId}</span>
                    <span className="font-mono text-xs text-muted-foreground truncate">
                      runtime={i.runtimeId}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-bold border uppercase",
                        sevMeta.color,
                      )}
                    >
                      {sevMeta.label}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-bold border",
                        statusMeta.color,
                      )}
                    >
                      {statusMeta.label}
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/40 text-foreground border-border border font-mono">
                      {TYPE_LABEL[i.type] ?? i.type}
                    </span>
                  </div>
                </div>

                {/* 摘要 */}
                <p className="text-sm text-foreground/90">{i.reason}</p>

                {/* 关键元数据 */}
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Server className="size-3" /> workspace={i.workspaceId}
                  </span>
                  {i.fallbackStrategy && (
                    <span className="flex items-center gap-1">
                      <RotateCcw className="size-3" /> 策略={i.fallbackStrategy}
                    </span>
                  )}
                  {i.alarmChannel && (
                    <span className="flex items-center gap-1">
                      <Webhook className="size-3" /> 报警={i.alarmChannel}
                    </span>
                  )}
                  <span className="ml-auto">触发 {elapsedMin} 分钟前</span>
                </div>

                {/* 展开详情 */}
                <div className="border-t border-border/40 pt-2">
                  <button
                    onClick={() => setExpandedId(isExpanded ? null : i.incidentId)}
                    className="text-[10px] font-medium text-muted-foreground hover:text-foreground flex items-center gap-1.5"
                  >
                    {isExpanded ? (
                      <>
                        <ChevronUp className="size-3" /> 收起详情
                      </>
                    ) : (
                      <>
                        <ChevronDown className="size-3" /> 展开详情 & Fallback 切换结果
                      </>
                    )}
                  </button>

                  {isExpanded && (
                    <div className="mt-2 bg-accent/10 border border-border/50 rounded-lg p-3 space-y-3 text-[11px]">
                      {/* Fallback 切换结果 */}
                      {!!i.switchResult && (
                        <div>
                          <div className="text-hint mb-1">Fallback 切换结果:</div>
                          <pre className="font-mono text-[10px] bg-card px-2 py-1 rounded border border-border/30 overflow-x-auto">
                            {JSON.stringify(i.switchResult, null, 2)}
                          </pre>
                        </div>
                      )}

                      {/* 解决信息 */}
                      {i.resolution && (
                        <div className="flex items-start gap-2">
                          <CheckCircle2 className="size-3.5 text-success shrink-0 mt-0.5" />
                          <div>
                            <div className="text-success font-semibold mb-0.5">解决记录</div>
                            <p className="text-muted-foreground">
                              {i.resolvedBy && `[${i.resolvedBy}] `}
                              {i.resolution}
                              {i.resolvedAt &&
                                `（${new Date(i.resolvedAt).toLocaleString()}）`}
                            </p>
                          </div>
                        </div>
                      )}

                      {/* 时间线 */}
                      <div className="text-[10px] text-muted-foreground space-y-0.5">
                        <div>
                          开启: {new Date(i.openedAt).toLocaleString()}
                        </div>
                        {i.alarmSentAt && (
                          <div>
                            报警发送: {new Date(i.alarmSentAt).toLocaleString()}
                          </div>
                        )}
                        {i.resolvedAt && (
                          <div>
                            解决: {new Date(i.resolvedAt).toLocaleString()}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 三类事件分类说明 */}
      <div className="border border-info/20 bg-info/5 rounded-lg p-4 text-[11px] text-muted-foreground space-y-2">
        <div className="flex items-start gap-2">
          <AlertTriangle className="size-4 text-info shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-foreground mb-1">三类事件分类</div>
            <ul className="space-y-1 list-disc pl-4">
              <li>
                <strong>A 类（自动可恢复）</strong>：心跳超时或进程崩溃，但存在可用的同 workspace 低成本 Provider → 自动 fallback，不需审批，30 秒内完成。
              </li>
              <li>
                <strong>B 类（人工介入）</strong>：连续 3 次以上 fallback 失败，或所有候选 Provider 不可用 → 报警（webhook）但不自动执行破坏性操作，等待人工决策。
              </li>
              <li>
                <strong>C 类（资源边界）</strong>：跨 workspace 借用资源或高成本 Provider（成本倍数&nbsp;&gt;&nbsp;1.5）→ 接入审批链路（M7+M9 接线，前置任务 B 修复后真实推进）。
              </li>
            </ul>
          </div>
        </div>
      </div>
      </div>
    </PageTransition>
  )
}

function SummaryCard({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string
  value: number
  icon: LucideIcon
  color: string
}) {
  return (
    <div className={cn("border rounded-lg p-3 space-y-1", color)}>
      <div className="flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide">{label}</span>
        <Icon className="size-4" />
      </div>
      <div className="text-2xl font-bold font-mono">{value}</div>
    </div>
  )
}