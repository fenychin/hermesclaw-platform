/**
 * /settings/capabilities —— 能力注册页
 *
 * 数据源：GET /api/capabilities（capability-registry.ts）
 * 展示：capabilityKey、版本、状态（active/deprecated/yanked）、health 趋势
 * 高风险操作（yank/deprecate）已接入后端真实路由，非占位
 *
 * 状态枚举与后端 schema.prisma `CapabilityVersion.status` 对齐：
 *   - 'draft' | 'active' | 'deprecated' | 'yanked'
 *   注意：'degraded' 属于 healthStatus 而非 status，不可混用。
 *
 * @module apps/web
 */

"use client"

import { useState, useEffect, useCallback } from "react"
import {
  CircleCheck,
  CircleAlert,
  CircleX,
  RefreshCw,
  Plug,
  Activity,
  Trash2,
  Archive,
  Shield,
  TriangleAlert,
  Loader2,
} from "lucide-react"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"

/**
 * 后端 /api/capabilities 返回的能力条目。
 * 字段对齐 `CapabilityVersion` schema + `CapabilityRegistration` 契约。
 */
interface CapabilityItem {
  capabilityId: string
  capabilityType: string
  version: string
  status: string // 'draft' | 'active' | 'deprecated' | 'yanked'
  healthStatus?: string // 'healthy' | 'degraded' | 'unhealthy' | 'unknown'
  displayName?: string
  description?: string
  tags?: string[]
  publishedBy?: string
  publishedAt?: string
  // 健康度统计（后端 listCapabilities 已返回，前端原缺失导致趋势展示不全）
  successCount?: number
  failureCount?: number
  avgLatencyMs?: number
  lastHealthCheckAt?: string
  deprecatedAt?: string
  deprecatedBy?: string
  deprecationReason?: string
}

type RegistryStatus = "active" | "yanked" | "deprecated" | "all"

const STATUS_META: Record<
  Exclude<RegistryStatus, "all">,
  { label: string; color: string; icon: React.ElementType; description: string }
> = {
  active: {
    label: "已注册",
    color: "bg-success/15 text-success border-success/30",
    icon: CircleCheck,
    description: "能力已注册，可正常调用",
  },
  yanked: {
    label: "已下线",
    color: "bg-danger/15 text-danger border-danger/30",
    icon: CircleX,
    description: "能力已被强制下线，调用将被阻断",
  },
  deprecated: {
    label: "已废弃",
    color: "bg-warning/15 text-warning border-warning/30",
    icon: TriangleAlert,
    description: "能力已被废弃，调用会写入 WARNING 审计但不阻断",
  },
}

const HEALTH_TREND_COLOR: Record<string, string> = {
  healthy: "text-success",
  degraded: "text-warning",
  unhealthy: "text-danger",
  unknown: "text-muted-foreground",
}

export default function CapabilitiesPage() {
  const [capabilities, setCapabilities] = useState<CapabilityItem[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<RegistryStatus>("all")
  // P1-1：记录当前正在操作的 capabilityId（deprecate/yank），用于按钮 loading 态
  const [actionPending, setActionPending] = useState<string | null>(null)

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoading(true)
      setError(null)
    }
    try {
      const res = await fetchWithWorkspace("/api/capabilities?pageSize=100")
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json()
      const caps: CapabilityItem[] = body.data?.capabilities ?? body.capabilities ?? []
      setCapabilities(caps)
      setIsLoading(false)
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      setIsLoading(false)
    }
  }, [])

  /** P1-1：Deprecate（降级废弃）—— 需 MEMBER 权限，body 需 reason */
  const handleDeprecate = async (cap: CapabilityItem) => {
    const reason = prompt(`确认废弃能力「${cap.capabilityId}」v${cap.version}？\n请输入废弃原因：`)
    if (!reason || !reason.trim()) return
    setActionPending(cap.capabilityId)
    try {
      const res = await fetch(
        `/api/capabilities/${encodeURIComponent(cap.capabilityId)}/${encodeURIComponent(cap.version)}/deprecate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // 不传 deprecatedBy，后端强制使用 ctx.userId（与 P0-1 修复一致）
          body: JSON.stringify({ reason: reason.trim() }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.success) {
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      toast.success(`已废弃能力 ${cap.capabilityId} v${cap.version}`)
      await fetchData(true)
    } catch (err: any) {
      toast.error(err instanceof Error ? err.message : "废弃操作失败")
    } finally {
      setActionPending(null)
    }
  }

  /** P1-1：Yank（强制下线）—— 需 ADMIN 权限，body 需 reason + confirm=true */
  const handleYank = async (cap: CapabilityItem) => {
    // 第一层确认
    if (!confirm(`⚠️ 紧急下线属于高危变更\n\n确认要强制下线能力「${cap.capabilityId}」v${cap.version}？\n下线后所有调用将被阻断。`)) return
    // 第二层：输入原因
    const reason = prompt(`请输入紧急下线原因：`)
    if (!reason || !reason.trim()) return
    setActionPending(cap.capabilityId)
    try {
      const res = await fetch(
        `/api/capabilities/${encodeURIComponent(cap.capabilityId)}/${encodeURIComponent(cap.version)}/yank`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // confirm: true 满足后端 checkConfirmValue 二次确认守卫
          // 不传 yankedBy，后端强制使用 ctx.userId
          body: JSON.stringify({ reason: reason.trim(), confirm: true }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.success) {
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      toast.success(`已强制下线能力 ${cap.capabilityId} v${cap.version}`)
      await fetchData(true)
    } catch (err: any) {
      toast.error(err instanceof Error ? err.message : "下线操作失败")
    } finally {
      setActionPending(null)
    }
  }

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const filtered = capabilities.filter((c) =>
    statusFilter === "all" ? true : c.status === statusFilter,
  )

  const stats = {
    total: capabilities.length,
    active: capabilities.filter((c) => c.status === "active").length,
    yanked: capabilities.filter((c) => c.status === "yanked").length,
    deprecated: capabilities.filter((c) => c.status === "deprecated").length,
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="能力注册表"
          description="系统自动注册的内置能力组件（技能 / 连接器 / 工作流）及其状态与健康趋势，仅供管理员监控"
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <button
            onClick={() => fetchData(false)}
            disabled={isLoading}
          className="self-start md:self-auto flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { key: "total", label: "全部", color: "text-foreground" },
          { key: "active", label: "已注册", color: "text-success" },
          { key: "deprecated", label: "已废弃", color: "text-warning" },
          { key: "yanked", label: "已下线", color: "text-danger" },
        ].map((s) => (
          <div
            key={s.key}
            className="bg-card border border-border rounded-lg p-3 text-center"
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
          { v: "active", l: "已注册" },
          { v: "deprecated", l: "已废弃" },
          { v: "yanked", l: "已下线" },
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
        <div className="border border-danger/30 bg-danger/5 rounded-lg p-4 text-sm text-danger">
          加载失败：{error}
          <button onClick={() => fetchData(false)} className="ml-3 underline">
            重试
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-40 bg-accent/30 rounded-lg animate-pulse border border-border/40"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-border rounded-2xl p-12 text-center bg-card/10">
          <Activity className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无能力记录</h3>
          <p className="text-xs text-muted-foreground mt-1">
            {statusFilter === "all"
              ? "当前工作区未注册任何 capability"
              : "该状态筛选下暂无记录"}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((cap) => {
            const status = cap.status as Exclude<RegistryStatus, "all">
            const meta = STATUS_META[status] ?? STATUS_META.active
            const Icon = meta.icon
            const isDeprecatedOrYanked = status === "deprecated" || status === "yanked"
            const hasHealthStats =
              (cap.successCount ?? 0) > 0 || (cap.failureCount ?? 0) > 0
            const totalCalls = (cap.successCount ?? 0) + (cap.failureCount ?? 0)
            const successRate =
              totalCalls > 0
                ? ((cap.successCount ?? 0) / totalCalls) * 100
                : null
            return (
              <div
                key={`${cap.capabilityId}:${cap.version}`}
                className={cn(
                  "bg-card border border-border rounded-lg p-4 space-y-3",
                  "hover:border-primary/30 hover:shadow-sm transition-all",
                  isDeprecatedOrYanked && "border-warning/20",
                )}
              >
                {/* 顶部：capabilityKey + 版本 + 状态徽章 */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-sm text-foreground truncate">
                        {cap.capabilityId}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/40 text-muted-foreground font-mono">
                        v{cap.version}
                      </span>
                    </div>
                    <div className="text-[10px] text-muted-foreground mt-0.5">
                      类型: {cap.capabilityType}
                      {cap.displayName && ` · ${cap.displayName}`}
                    </div>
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

                {/* 描述 */}
                {cap.description && (
                  <div className="text-[11px] text-muted-foreground bg-accent/20 rounded-lg px-2.5 py-1.5">
                    {cap.description}
                  </div>
                )}

                {/* 废弃原因（仅 deprecated/yanked 状态展示） */}
                {isDeprecatedOrYanked && cap.deprecationReason && (
                  <div className="text-[10px] text-warning bg-warning/5 border border-warning/20 rounded-lg px-2.5 py-1.5">
                    <span className="font-semibold">原因：</span>
                    {cap.deprecationReason}
                    {cap.deprecatedBy && (
                      <span className="ml-2 text-muted-foreground">
                        by {cap.deprecatedBy}
                      </span>
                    )}
                  </div>
                )}

                {/* 健康趋势：成功率 + 平均延迟 + 健康状态 + 最近检查时间 */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-muted-foreground">健康状态:</span>
                    <div
                      className={cn(
                        "font-mono font-bold",
                        HEALTH_TREND_COLOR[cap.healthStatus ?? "unknown"],
                      )}
                    >
                      {cap.healthStatus ?? "unknown"}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">成功率:</span>
                    <div className="font-mono text-foreground">
                      {hasHealthStats && successRate !== null
                        ? `${successRate.toFixed(1)}% (${cap.successCount}/${totalCalls})`
                        : "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">平均延迟:</span>
                    <div className="font-mono text-foreground">
                      {hasHealthStats && (cap.avgLatencyMs ?? 0) > 0
                        ? `${Math.round(cap.avgLatencyMs ?? 0)}ms`
                        : "—"}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">发布者:</span>
                    <div className="font-mono text-foreground truncate">
                      {cap.publishedBy ?? "—"}
                    </div>
                  </div>
                  {cap.lastHealthCheckAt && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">最近检查:</span>
                      <span className="text-foreground ml-1">
                        {new Date(cap.lastHealthCheckAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                  )}
                  {cap.publishedAt && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">发布时间:</span>
                      <span className="text-foreground ml-1">
                        {new Date(cap.publishedAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                  )}
                </div>

                {/* P1-1：高风险操作按钮（已接入后端 deprecate/yank 路由） */}
                <div className="flex items-center gap-2 pt-2 border-t border-border/30">
                  <button
                    type="button"
                    onClick={() => handleDeprecate(cap)}
                    disabled={actionPending !== null || status === "yanked"}
                    title={status === "yanked" ? "已下线能力不可再废弃" : "废弃此能力（需 MEMBER 权限）"}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-warning bg-warning/10 border border-warning/30 hover:bg-warning/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {actionPending === cap.capabilityId ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Archive className="size-3" />
                    )}
                    Deprecate
                  </button>
                  <button
                    type="button"
                    onClick={() => handleYank(cap)}
                    disabled={actionPending !== null || status === "yanked"}
                    title={status === "yanked" ? "已下线" : "强制下线（需 ADMIN 权限，高危）"}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-danger bg-danger/10 border border-danger/30 hover:bg-danger/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {actionPending === cap.capabilityId ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Trash2 className="size-3" />
                    )}
                    Yank
                  </button>
                  <span className="text-[10px] text-hint ml-auto flex items-center gap-1">
                    <Shield className="size-3" />
                    {status === "yanked" ? "已下线" : "Deprecate: MEMBER · Yank: ADMIN"}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：Capability Registry（capability-registry.ts）→ GET /api/capabilities。Deprecate 需 MEMBER 权限，Yank 需 ADMIN 权限（高危二次确认）。
      </div>
      </div>
    </PageTransition>
  )
}