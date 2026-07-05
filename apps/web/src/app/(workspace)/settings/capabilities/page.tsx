/**
 * /settings/capabilities —— Capability × Runtime 绑定状态页面
 *
 * M8 任务 1：展示所有已注册 Capability 及其绑定的 Runtime 状态
 *
 * 关键设计：
 * - Capability 三态（available 绿色 / partial 黄色 / unavailable 红色 / unbound 灰）
 * - partial 状态必须显示具体 reason（如"memory 能力暂未支持"），不可只显示 partial
 * - 绑定的 runtimeId / health / 最近心跳作为"执行证据"
 * - 每个状态卡包含 AuditTracePanel 入口（满足 AGENTS.md "必须展示结果如何产生"）
 *
 * @module apps/web
 */

"use client"

import { useState } from "react"
import { useWorkspaceData } from "@/hooks/use-workspace"
import { useCapabilityStatus } from "@/hooks/use-runtime-approvals"
import { AuditTracePanel } from "@/components/m8/AuditTracePanel"
import {
  CircleCheck,
  CircleAlert,
  CircleDashed,
  CircleX,
  RefreshCw,
  Plug,
  ShieldHalf,
  Activity,
  Power,
} from "lucide-react"
import { cn } from "@/lib/utils"

type EffectiveStatus = "available" | "partial" | "unavailable" | "unbound"

const STATUS_META: Record<
  EffectiveStatus,
  { label: string; color: string; icon: any; description: string }
> = {
  available: {
    label: "可用",
    color: "bg-success/15 text-success border-success/30",
    icon: CircleCheck,
    description: "capability 已绑定且 runtime 健康，可正常调用",
  },
  partial: {
    label: "部分可用",
    color: "bg-warning/15 text-warning border-warning/30",
    icon: ShieldHalf,
    description: "runtime 健康但 capability 部分方法未实现（降级警告）",
  },
  unavailable: {
    label: "不可用",
    color: "bg-danger/15 text-danger border-danger/30",
    icon: CircleX,
    description: "runtime 不可用或绑定失效",
  },
  unbound: {
    label: "未绑定",
    color: "bg-muted text-muted-foreground border-border",
    icon: CircleDashed,
    description: "capability 尚未绑定到任何 runtime 实例",
  },
}

const HEALTH_COLOR: Record<string, string> = {
  healthy: "text-success",
  degraded: "text-warning",
  unavailable: "text-danger",
  unknown: "text-muted-foreground",
}

export default function CapabilitiesPage() {
  const { workspace } = useWorkspaceData()
  const workspaceId = workspace?.id ?? "default"

  const { capabilities, isLoading, error, refresh } = useCapabilityStatus(workspaceId)
  const [statusFilter, setStatusFilter] = useState<"all" | EffectiveStatus>("all")

  const filtered = capabilities.filter((c) =>
    statusFilter === "all" ? true : c.capabilityEffectiveStatus === statusFilter,
  )

  const stats = {
    total: capabilities.length,
    available: capabilities.filter((c) => c.capabilityEffectiveStatus === "available").length,
    partial: capabilities.filter((c) => c.capabilityEffectiveStatus === "partial").length,
    unavailable: capabilities.filter((c) => c.capabilityEffectiveStatus === "unavailable").length,
    unbound: capabilities.filter((c) => c.capabilityEffectiveStatus === "unbound").length,
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* 标题 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Plug className="size-6 text-primary" />
            Capability × Runtime 绑定
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            系统已注册的能力及其关联 Runtime 实例健康状态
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

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { key: "available", label: "可用", color: "text-success" },
          { key: "partial", label: "部分可用", color: "text-warning" },
          { key: "unavailable", label: "不可用", color: "text-danger" },
          { key: "unbound", label: "未绑定", color: "text-muted-foreground" },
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

      {/* 状态筛选 */}
      <div className="flex items-center gap-2 border-b border-border/60 pb-3">
        {([
          { v: "all", l: "全部" },
          { v: "available", l: "可用" },
          { v: "partial", l: "部分可用" },
          { v: "unavailable", l: "不可用" },
          { v: "unbound", l: "未绑定" },
        ] as const).map((t) => (
          <button
            key={t.v}
            onClick={() => setStatusFilter(t.v)}
            className={cn(
              "px-3 py-1 rounded-lg text-xs font-medium transition-all border",
              statusFilter === t.v
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "border-border text-muted-foreground hover:bg-accent/40",
            )}
          >
            {t.l} ({t.v === "all" ? stats.total : stats[t.v as keyof typeof stats]})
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
              className="h-40 bg-accent/30 rounded-xl animate-pulse border border-border/40"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-border rounded-2xl p-12 text-center bg-card/10">
          <Activity className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无 Capability 记录</h3>
          <p className="text-xs text-muted-foreground mt-1">
            {statusFilter === "all"
              ? "当前工作区未注册任何 capability"
              : "该状态筛选下暂无记录"}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((cap) => {
            const status = cap.capabilityEffectiveStatus
            const meta = STATUS_META[status]
            const Icon = meta.icon
            return (
              <div
                key={`${cap.workspaceId}:${cap.capabilityKey}`}
                data-testid={`capability-card-${cap.capabilityKey}`}
                className={cn(
                  "bg-card/40 border border-border rounded-xl p-4 space-y-3",
                  "hover:border-primary/30 hover:shadow-sm transition-all",
                )}
              >
                {/* 顶部：capability key + 状态徽章 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-sm text-foreground truncate">
                        {cap.capabilityKey}
                      </span>
                      {cap.version && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/40 text-muted-foreground">
                          v{cap.version}
                        </span>
                      )}
                    </div>
                    {cap.capabilityType && (
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        类型: {cap.capabilityType}
                      </div>
                    )}
                  </div>
                  <div
                    className={cn(
                      "flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10px] font-bold shrink-0",
                      meta.color,
                    )}
                  >
                    <Icon className="size-3" />
                    {meta.label}
                  </div>
                </div>

                {/* 状态描述（必须有 partial reason 等） */}
                {cap.reason && (
                  <div className="text-[11px] text-muted-foreground bg-accent/20 rounded-lg px-2.5 py-1.5">
                    {cap.reason}
                  </div>
                )}

                {/* 绑定 Runtime 信息 */}
                {status !== "unbound" ? (
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-muted-foreground">runtimeId:</span>
                      <div className="font-mono text-foreground truncate">
                        {cap.boundRuntimeId ?? "—"}
                      </div>
                    </div>
                    <div>
                      <span className="text-muted-foreground">健康:</span>
                      <div
                        className={cn(
                          "font-mono font-bold",
                          HEALTH_COLOR[cap.runtimeHealthStatus ?? "unknown"],
                        )}
                      >
                        {cap.runtimeHealthStatus ?? "unknown"}
                      </div>
                    </div>
                    <div>
                      <span className="text-muted-foreground">活跃租约:</span>
                      <div className="font-mono text-foreground">
                        {cap.activeLeaseCount ?? "—"}
                      </div>
                    </div>
                    <div>
                      <span className="text-muted-foreground">最近心跳:</span>
                      <div className="font-mono text-foreground">
                        {cap.lastHeartbeatAt
                          ? new Date(cap.lastHeartbeatAt).toLocaleTimeString()
                          : "—"}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-muted-foreground italic">
                    该 capability 未绑定到任何 runtime 实例，调用前需先建立绑定。
                  </div>
                )}

                {/* 审计追溯入口（任务 5） */}
                <AuditTracePanel targetId={cap.capabilityKey} workspaceId={cap.workspaceId} />
              </div>
            )
          })}
        </div>
      )}

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：DB 持久化（RuntimeLease + RuntimeBinding + RuntimeHeartbeat）。M8 演示期间 PoolManager 内存态数据未注入到 apps/web，故 activeLeaseCount/lastHeartbeatAt 可能为占位值。
      </div>
    </div>
  )
}