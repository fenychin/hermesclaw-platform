/**
 * /settings/runtime —— Runtime 实例状态页面
 *
 * M8 任务 2：展示所有活跃 Runtime 实例，包括：
 * - leaseMode / workspaceId / 状态（healthy/degraded/blocked/draining/dead）
 * - 资源使用情况（CPU/内存/队列/FD）
 * - 高风险操作入口（如手动 terminate），点击触发审批流程而非直接执行
 * - 区分 Hermes 与 OpenClaw 实例展示方式
 *
 * 关键设计：
 * - 健康状态用 lastHeartbeatAt 距今时间推导（与 PoolManager 逻辑一致）
 * - 每个实例含 AuditTracePanel 入口
 * - 「手动终止」按钮触发审批模态，而非直接调 API
 * - 高风险按钮默认禁用 + "需要审批" 提示（M7 治理联动）
 *
 * @module apps/web
 */

"use client"

import { useState } from "react"
import { useWorkspaceData } from "@/hooks/use-workspace"
import { useRuntimeInstancesSSE } from "@/hooks/use-runtime-instances-sse"
import { AuditTracePanel } from "@/components/m8/AuditTracePanel"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import {
  Box,
  RefreshCw,
  Cpu,
  MemoryStick,
  Terminal as TerminalIcon,
  Activity,
  Power,
  StopCircle,
  ExternalLink,
  ShieldAlert,
  Loader2,
  Boxes,
  Plus,
  Unplug,
  Plug,
  Wifi,
  WifiOff,
  ChevronDown,
  Info,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { fetchWithWorkspace } from "@/lib/api-client"

const HEALTH_META: Record<
  "healthy" | "degraded" | "unavailable" | "unknown",
  { label: string; color: string; icon: any; description: string }
> = {
  healthy: {
    label: "健康",
    color: "bg-success/15 text-success border-success/30",
    icon: Activity,
    description: "心跳稳定 + 资源指标正常",
  },
  degraded: {
    label: "降级",
    color: "bg-warning/15 text-warning border-warning/30",
    icon: ShieldAlert,
    description: "心跳延迟或资源接近告警阈值",
  },
  unavailable: {
    label: "不可用",
    color: "bg-danger/15 text-danger border-danger/30",
    icon: StopCircle,
    description: "心跳丢失或进程已终止",
  },
  unknown: {
    label: "未知",
    color: "bg-muted text-muted-foreground border-border",
    icon: Boxes,
    description: "暂未上报心跳",
  },
}

export default function RuntimePage() {
  const { workspace } = useWorkspaceData()
  // 兜底链：undefined / null / 空字符串都降级到 "default"（dev 环境无登录时硬编码空 id）
  const workspaceId = workspace?.id?.trim() || "default"

  // M11 升级：改用 SSE 订阅（§L.3.3 真实推送 + §L.3.5 状态解耦）
  const { instances, isLoading, error, connectionStatus, refresh } =
    useRuntimeInstancesSSE(workspaceId)
  const [domainFilter, setDomainFilter] = useState<"all" | "hermes" | "openclaw">("all")
  const [terminatingId, setTerminatingId] = useState<string | null>(null)
  const [creatingLease, setCreatingLease] = useState(false)
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null)

  // §L.3.1：新建连接（创建租约）入口
  const handleCreateLease = async () => {
    setCreatingLease(true)
    try {
      const res = await fetchWithWorkspace("/api/runtime/leases", {
        method: "POST",
        // P1-W1 适配：workspaceId 改用 header 传递（后端 withRBAC + buildWorkspaceContext 解析）
        // body 中不再传 workspaceId，避免越权风险
        headers: {
          "Content-Type": "application/json",
          "x-workspace-id": workspaceId,
        },
        body: JSON.stringify({
          capabilityKey: "default-hermes",
          leaseMode: "sticky",
          ttlSec: 3600,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        // 把 Zod 详细错误展开给用户/测试，便于排错
        const detail = body.detail?.fieldErrors
          ? JSON.stringify(body.detail.fieldErrors)
          : ""
        throw new Error(`${body.error ?? `创建租约失败 (${res.status})`}${detail ? ` — ${detail}` : ""}`)
      }
      toast.success(`已创建租约 ${body.data.leaseId.slice(0, 24)}…`)
    } catch (err: any) {
      toast.error(err.message ?? "创建租约失败")
    } finally {
      setCreatingLease(false)
    }
  }

  // §L.3.2：断开入口（L3 级 confirm() 二次确认，不走审批）
  const handleDisconnect = async (instance: (typeof instances)[number]) => {
    // §L.3.2 防御：leaseId 为空时拒绝（避免 invalid path）
    if (!instance.leaseId) {
      toast.error("该实例缺少 leaseId，无法断开")
      return
    }
    if (
      !confirm(
        `确认要断开 Runtime 租约吗？\n\nruntimeId: ${instance.runtimeId}\nleaseId: ${instance.leaseId}\n\n此操作直接收回租约（不再保留实例），不会进入审批。`,
      )
    ) {
      return
    }
    setDisconnectingId(instance.runtimeId)
    try {
      const res = await fetch(
        `/api/runtime/leases/${encodeURIComponent(instance.leaseId)}/disconnect`,
        {
          method: "POST",
          // P1-W1 适配：workspaceId 改用 header 传递（后端 withRBAC + buildWorkspaceContext 解析）
          headers: {
            "Content-Type": "application/json",
            "x-workspace-id": workspaceId,
          },
          body: JSON.stringify({ reason: "manual disconnect from /settings/runtime" }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `断开失败 (${res.status})`)
      }
      toast.success(`已断开租约 ${instance.leaseId.slice(0, 24)}…`)
    } catch (err: any) {
      toast.error(err.message ?? "断开失败")
    } finally {
      setDisconnectingId(null)
    }
  }

  // 关键约束：高风险操作不直接执行，必须走审批
  // 这里是页面层的"触发审批"——调用真实 API 但意识到会进入 pending 状态
  const handleManualTerminate = async (instance: (typeof instances)[number]) => {
    if (!confirm(`确认要手动终止健康的 runtime 实例吗？\n\nruntimeId: ${instance.runtimeId}\n\n⚠️ 这是一个高风险操作，将进入审批流程，不会直接执行。`)) {
      return
    }

    setTerminatingId(instance.runtimeId)
    try {
      const res = await fetch(
        `/api/runtime/instances/${encodeURIComponent(instance.runtimeId)}/terminate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId,
            requestedBy: workspaceId, // TODO: 替换为当前登录用户
          }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(body.error ?? `审批发起失败 (${res.status})`)
      }
      // 关键：成功响应是 "pending"，不是 "terminated"
      toast.success(
        `审批请求已创建。runtime ${instance.runtimeId} 进入审批状态，待审批通过后才会真正终止。`,
        { duration: 6000 },
      )
      refresh()
    } catch (err: any) {
      toast.error(err.message ?? "审批请求失败")
    } finally {
      setTerminatingId(null)
    }
  }

  const filtered = instances.filter((i) =>
    domainFilter === "all" ? true : i.executionDomain === domainFilter,
  )

  const stats = {
    total: instances.length,
    hermes: instances.filter((i) => i.executionDomain === "hermes").length,
    openclaw: instances.filter((i) => i.executionDomain === "openclaw").length,
    healthy: instances.filter((i) => i.runtimeHealthStatus === "healthy").length,
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Runtime 实例状态"
          description="活跃 Runtime 实例（含 Hermes 进程实例与 OpenClaw Gateway 代理）"
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <div className="flex items-center gap-2 self-start md:self-auto">
          {/* §L.3.3：连接状态 pill（与 EventStream 状态机解耦 — §L.3.5） */}
          <ConnectionPill status={connectionStatus} onRetry={refresh} />
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="create-lease-btn"
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            新建连接
          </button>
          <button
            onClick={refresh}
            disabled={isLoading}
            className="flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
          </button>
        </div>
      </div>

      {/* 统计 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { key: "total", label: "实例总数", color: "text-foreground" },
          { key: "hermes", label: "Hermes 侧", color: "text-blue-500" },
          { key: "openclaw", label: "OpenClaw 侧", color: "text-purple-500" },
          { key: "healthy", label: "健康实例", color: "text-success" },
        ].map((s) => (
          <div
            key={s.key}
            className="bg-card border border-border rounded-xl p-3 text-center"
          >
            <div className={cn("text-2xl font-bold", s.color)}>
              {stats[s.key as keyof typeof stats]}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{s.label}</div>
          </div>
        ))}
      </div>

      {/* 空态引导：实例数为 0 时显眼提示激活入口 */}
      {!isLoading && !error && stats.total === 0 && (
        <div className="border border-primary/30 bg-primary/5 rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
              <Plus className="size-4 text-primary" />
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">尚未创建任何 Runtime 实例</div>
              <p className="text-xs text-muted-foreground mt-0.5">
                点击「新建连接」创建首个租约，系统将自动启动心跳上报与实时 SSE 推送。
              </p>
            </div>
          </div>
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="empty-guide-create-lease-btn"
            className="flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 shrink-0"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            立即新建连接
          </button>
        </div>
      )}

      {/* 域筛选 */}
      <div className="flex items-center gap-2 border-b border-border/60 pb-3">
        {([
          { v: "all", l: "全部" },
          { v: "hermes", l: "Hermes 侧" },
          { v: "openclaw", l: "OpenClaw 侧" },
        ] as const).map((t) => (
          <button
            key={t.v}
            onClick={() => setDomainFilter(t.v)}
            className={cn(
              "px-3 py-1 rounded-lg text-xs font-medium transition-all border",
              domainFilter === t.v
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "border-border text-muted-foreground hover:bg-accent/40",
            )}
          >
            {t.l} (
            {t.v === "all"
              ? instances.length
              : instances.filter((i) => i.executionDomain === t.v).length}
            )
          </button>
        ))}
      </div>

      {/* 内容 */}
      {error && (
        <div className="border border-danger/30 bg-danger/5 rounded-xl p-4 text-sm text-danger">
          加载失败：{error}
          <button onClick={refresh} className="ml-3 underline">
            重试
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-44 bg-accent/30 rounded-xl animate-pulse border border-border/40"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-border rounded-2xl p-12 text-center bg-card/10">
          <TerminalIcon className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无活跃 Runtime 实例</h3>
          <p className="text-xs text-muted-foreground mt-1">
            所有 capability 均未创建活跃租约
          </p>
          {/* §L.3.1：空态内联"新建连接"按钮 — 满足"3 步决策闭环"中的"出" */}
          <button
            onClick={handleCreateLease}
            disabled={creatingLease}
            data-testid="empty-create-lease-btn"
            className="mt-4 inline-flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {creatingLease ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
            立即新建连接
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((instance) => {
            const health = HEALTH_META[instance.runtimeHealthStatus ?? "unknown"]
            const Icon = health.icon
            const isOpenclaw = instance.executionDomain === "openclaw"
            return (
              <div
                key={instance.leaseId}
                data-testid={`runtime-card-${instance.runtimeId}`}
                className={cn(
                  "bg-card border border-border rounded-xl p-4 space-y-3",
                  "hover:border-primary/30 hover:shadow-sm transition-all",
                )}
              >
                {/* 顶部 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono font-bold text-sm truncate">{instance.runtimeId}</div>
                    <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                      lease: {instance.leaseId ? instance.leaseId.slice(0, 16) : "—"}...
                    </div>
                  </div>
                  <div
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0",
                      isOpenclaw
                        ? "bg-purple-500/15 text-purple-400 border-purple-500/30"
                        : "bg-blue-500/15 text-blue-400 border-blue-500/30",
                    )}
                  >
                    {instance.executionDomain}
                  </div>
                </div>

                {/* 健康徽章 + leaseMode */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold",
                      health.color,
                    )}
                  >
                    <Icon className="size-3" />
                    {health.label}
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-accent/40 text-muted-foreground font-mono">
                    {instance.leaseMode}
                  </span>
                  {instance.capabilityKey && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono">
                      {instance.capabilityKey}
                    </span>
                  )}
                </div>

                {/* 健康描述 */}
                <div className="text-[11px] text-muted-foreground">
                  {health.description}
                  {typeof instance.openIncidentCount === "number" && instance.openIncidentCount > 0 && (
                    <span className="ml-2 text-danger font-medium">
                      ⚠️ {instance.openIncidentCount} 个未解决事件
                    </span>
                  )}
                </div>

                {/* 资源使用（如果可用） */}
                {(instance.cpuPct !== null && instance.cpuPct !== undefined || instance.memoryMb !== null && instance.memoryMb !== undefined) && (
                  <div className="grid grid-cols-4 gap-2 text-[11px] bg-accent/20 rounded-lg p-2">
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <Cpu className="size-2.5" />CPU
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.cpuPct !== null && instance.cpuPct !== undefined ? `${instance.cpuPct.toFixed(0)}%` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <MemoryStick className="size-2.5" />MEM
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.memoryMb !== null && instance.memoryMb !== undefined ? `${instance.memoryMb}MB` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">队列</div>
                      <div className="font-mono text-foreground">
                        {instance.queueDepth ?? "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">FD</div>
                      <div className="font-mono text-foreground">
                        {instance.fdCount ?? "—"}
                      </div>
                    </div>
                  </div>
                )}

                {/* 元数据 */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-muted-foreground">最近心跳:</span>
                    <span className="ml-1 font-mono text-foreground">
                      {instance.lastHeartbeatAt
                        ? new Date(instance.lastHeartbeatAt).toLocaleString()
                        : "—"}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">租约到期:</span>
                    <span className="ml-1 font-mono text-foreground">
                      {instance.expiresAt
                        ? new Date(instance.expiresAt).toLocaleString()
                        : "—"}
                    </span>
                  </div>
                </div>

                {/* 操作区：§L.3.2 断开（L3 直走） + 高危终止（需审批） */}
                <div className="border-t border-border/40 pt-2 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    {/* §L.3.2：断开入口（L3 confirm 二次确认） */}
                    <button
                      type="button"
                      disabled={disconnectingId === instance.runtimeId}
                      onClick={() => handleDisconnect(instance)}
                      data-testid={`disconnect-btn-${instance.runtimeId}`}
                      className={cn(
                        "flex items-center gap-1 text-[11px] px-3 py-1 rounded-lg transition-colors",
                        "border border-warning/30 text-warning hover:bg-warning/10",
                        "disabled:opacity-50",
                      )}
                      title="断开租约（L3 级，confirm 二次确认后直走 reclaimLease）"
                    >
                      {disconnectingId === instance.runtimeId ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Unplug className="size-3" />
                      )}
                      断开
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-muted-foreground">高风险操作</span>
                    <button
                      type="button"
                      disabled={terminatingId === instance.runtimeId}
                      onClick={() => handleManualTerminate(instance)}
                      data-testid={`terminate-btn-${instance.runtimeId}`}
                      className={cn(
                        "flex items-center gap-1 text-[11px] px-3 py-1 rounded-lg transition-colors",
                        "border border-danger/30 text-danger hover:bg-danger/10",
                        "disabled:opacity-50",
                      )}
                    >
                      {terminatingId === instance.runtimeId ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Power className="size-3" />
                      )}
                      手动终止
                      <span className="text-[9px] opacity-70">(需审批)</span>
                    </button>
                  </div>
                </div>

                {/* 审计追溯（任务 5） */}
                <AuditTracePanel
                  targetId={instance.runtimeId}
                  workspaceId={instance.workspaceId}
                />
              </div>
            )
          })}
        </div>
      )}

      {/* 治理联动 + 数据源说明（默认折叠为一行，点击展开 — 减少首屏视觉噪音） */}
      <RuntimeDetailsSection />
      </div>
    </PageTransition>
  )
}

// ============================================================
// 子组件：连接状态 pill（§L.3.3 — 与 EventStream 状态机解耦）
// ============================================================

function ConnectionPill({
  status,
  onRetry,
}: {
  status: "connecting" | "connected" | "reconnecting" | "disconnected"
  onRetry: () => void
}) {
  const META: Record<typeof status, { label: string; color: string; icon: any; showRetry: boolean }> = {
    connecting: { label: "连接中", color: "bg-info/15 text-info border-info/30", icon: Loader2, showRetry: false },
    connected: { label: "实时", color: "bg-success/15 text-success border-success/30", icon: Wifi, showRetry: false },
    reconnecting: { label: "重连中", color: "bg-warning/15 text-warning border-warning/30", icon: RefreshCw, showRetry: false },
    disconnected: { label: "已断开", color: "bg-danger/15 text-danger border-danger/30", icon: WifiOff, showRetry: true },
  }
  const m = META[status]
  const Icon = m.icon
  return (
    <div
      data-testid="runtime-connection-pill"
      className={cn(
        "flex items-center gap-1 text-[10px] px-2 py-1 rounded-full border font-bold",
        m.color,
      )}
    >
      <Icon className={cn("size-3", status === "connecting" && "animate-spin", status === "reconnecting" && "animate-spin")} />
      {m.label}
      {m.showRetry && (
        <button
          onClick={onRetry}
          className="ml-1 underline underline-offset-2 hover:no-underline"
          data-testid="runtime-connection-retry"
        >
          重试连接
        </button>
      )}
    </div>
  )
}

// ============================================================
// 子组件：治理联动 + 数据源详情（默认折叠，点击展开）
// —— 减少首屏视觉噪音，同时保留 M7 红线宣教 + 开发者上下文
// ============================================================

function RuntimeDetailsSection() {
  const [open, setOpen] = useState(false)
  return (
    <div className="border border-border/40 rounded-xl bg-card/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="runtime-details-toggle"
        className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-muted-foreground hover:bg-accent/30 transition-colors"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          <Info className="size-3.5" />
          治理联动 & 数据源说明
        </span>
        <ChevronDown
          className={cn("size-3.5 transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <div className="px-4 pb-4 pt-1 space-y-3 text-[11px] text-muted-foreground border-t border-border/30">
          {/* M7 治理联动 */}
          <div className="flex items-start gap-2 pt-2">
            <ShieldAlert className="size-3.5 text-info shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-foreground">高风险操作治理联动（M7 红线）</div>
              <p>
                「手动终止」按钮不会直接终止 runtime，而是触发 Runtime 审批流程。
                操作会进入 pending 状态，待管理员批准后方可执行。批准通过后，
                状态变为 executing → executed/failed，与 AgentLog 和 AuditLog 联动记录。
              </p>
              <p>
                「断开」按钮属于 <b>L3 级二次确认</b>（confirm 后直走 reclaimLease + emit runtime.lease.reclaimed + 写 AuditLog），
                不进入审批队列。
              </p>
            </div>
          </div>
          {/* 数据源 */}
          <div className="flex items-start gap-2 pt-2 border-t border-border/20">
            <Info className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-foreground">数据源</div>
              <p>
                RuntimeLease + RuntimeHeartbeat + RuntimeInstance 三张 DB 表，<b>实时通过 SSE 推送</b>（/api/runtime/instances/events），
                30s 兜底轮询保证序列缺口可恢复。
              </p>
              <p>
                当前 M11 阶段：mock heartbeat emitter 每 5s 写 RuntimeHeartbeat（CPU/MEM/queue 为模拟分布：healthy 90% / degraded 8% / blocked 2%），
                生产环境应替换为 ProcessProvisioner 真实进程 metrics。
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}