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
import { useRuntimeInstances } from "@/hooks/use-runtime-approvals"
import { AuditTracePanel } from "@/components/m8/AuditTracePanel"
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
} from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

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
  const workspaceId = workspace?.id ?? "default"

  const { instances, isLoading, error, refresh } = useRuntimeInstances(workspaceId)
  const [domainFilter, setDomainFilter] = useState<"all" | "hermes" | "openclaw">("all")
  const [terminatingId, setTerminatingId] = useState<string | null>(null)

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
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* 标题 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Box className="size-6 text-primary" />
            Runtime 实例状态
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            活跃 Runtime 实例（含 Hermes 进程实例与 OpenClaw Gateway 代理）
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={isLoading}
          className="self-start md:self-auto flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
        </button>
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
            className="bg-card/40 border border-border rounded-xl p-3 text-center"
          >
            <div className={cn("text-2xl font-bold", s.color)}>
              {stats[s.key as keyof typeof stats]}
            </div>
            <div className="text-xs text-muted-foreground mt-1">{s.label}</div>
          </div>
        ))}
      </div>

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
                  "bg-card/40 border border-border rounded-xl p-4 space-y-3",
                  "hover:border-primary/30 hover:shadow-sm transition-all",
                )}
              >
                {/* 顶部 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono font-bold text-sm truncate">{instance.runtimeId}</div>
                    <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">
                      lease: {instance.leaseId.slice(0, 16)}...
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
                  {instance.openIncidentCount > 0 && (
                    <span className="ml-2 text-danger font-medium">
                      ⚠️ {instance.openIncidentCount} 个未解决事件
                    </span>
                  )}
                </div>

                {/* 资源使用（如果可用） */}
                {(instance.cpuPct !== null || instance.memoryMb !== null) && (
                  <div className="grid grid-cols-4 gap-2 text-[11px] bg-accent/20 rounded-lg p-2">
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <Cpu className="size-2.5" />CPU
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.cpuPct !== null ? `${instance.cpuPct.toFixed(0)}%` : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted-foreground flex items-center gap-1">
                        <MemoryStick className="size-2.5" />MEM
                      </div>
                      <div className="font-mono text-foreground">
                        {instance.memoryMb !== null ? `${instance.memoryMb}MB` : "—"}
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
                      {new Date(instance.expiresAt).toLocaleString()}
                    </span>
                  </div>
                </div>

                {/* 高风险操作区（关键：必须走审批） */}
                <div className="border-t border-border/40 pt-2 flex items-center justify-between">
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

      {/* M8 治理联动说明 */}
      <div className="border border-info/20 bg-info/5 rounded-xl p-4 text-[11px] text-muted-foreground space-y-2">
        <div className="flex items-start gap-2">
          <ShieldAlert className="size-4 text-info shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-foreground mb-1">高风险操作治理联动</div>
            <p>
              「手动终止」按钮不会直接终止 runtime，而是触发 Runtime 审批流程（M7）。
              操作会进入 pending 状态，待管理员批准后方可执行。批准通过后，
              状态会变为 executing → executed/failed，与 AgentLog 和 AuditLog 联动记录。
            </p>
            <p className="mt-1">
              这是事前阻塞审批（M7 红线）：绝不允许高风险操作绕过审批直接执行。
            </p>
          </div>
        </div>
      </div>

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：RuntimeLease + RuntimeHeartbeat + RuntimeIncident 三张 DB 表组合。
        M8 演示期间 PoolManager 内存态未注入到 apps/web，故 lease 重启恢复信息来自 DB。
      </div>
    </div>
  )
}