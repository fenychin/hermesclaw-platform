/**
 * /settings/capabilities —— 能力注册页
 *
 * 数据源：GET /api/capabilities（capability-registry.ts）
 * 展示：capabilityKey、版本、状态（registered/yanked/degraded）、health 趋势
 * 高风险操作（yank/deprecate）本次仅展示入口按钮但先禁用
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
} from "lucide-react"
import { cn } from "@/lib/utils"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"

/** 后端 /api/capabilities 返回的能力条目 */
interface CapabilityItem {
  capabilityId: string
  capabilityType: string
  version: string
  status: string // "registered" | "yanked" | "degraded"
  healthStatus?: string
  displayName?: string
  description?: string
  tags?: string[]
  publishedBy?: string
  publishedAt?: string
}

type RegistryStatus = "registered" | "yanked" | "degraded" | "all"

const STATUS_META: Record<
  Exclude<RegistryStatus, "all">,
  { label: string; color: string; icon: React.ElementType; description: string }
> = {
  registered: {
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
  degraded: {
    label: "已降级",
    color: "bg-warning/15 text-warning border-warning/30",
    icon: TriangleAlert,
    description: "能力健康度下降，部分功能可能不可用",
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

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoading(true)
      setError(null)
    }
    try {
      const res = await fetch("/api/capabilities?pageSize=100")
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

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const filtered = capabilities.filter((c) =>
    statusFilter === "all" ? true : c.status === statusFilter,
  )

  const stats = {
    total: capabilities.length,
    registered: capabilities.filter((c) => c.status === "registered").length,
    yanked: capabilities.filter((c) => c.status === "yanked").length,
    degraded: capabilities.filter((c) => c.status === "degraded").length,
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="能力注册"
          description="系统已注册的能力组件及其当前状态与健康趋势"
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
          { key: "registered", label: "已注册", color: "text-success" },
          { key: "degraded", label: "已降级", color: "text-warning" },
          { key: "yanked", label: "已下线", color: "text-danger" },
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
          { v: "registered", l: "已注册" },
          { v: "degraded", l: "已降级" },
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
        <div className="border border-danger/30 bg-danger/5 rounded-xl p-4 text-sm text-danger">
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
              className="h-40 bg-accent/30 rounded-xl animate-pulse border border-border/40"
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
            const meta = STATUS_META[status] ?? STATUS_META.registered
            const Icon = meta.icon
            const isDegradedOrYanked = status === "degraded" || status === "yanked"
            return (
              <div
                key={cap.capabilityId}
                className={cn(
                  "bg-card/40 border border-border rounded-xl p-4 space-y-3",
                  "hover:border-primary/30 hover:shadow-sm transition-all",
                  isDegradedOrYanked && "border-warning/20",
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

                {/* 健康趋势 */}
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-muted-foreground">健康趋势:</span>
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
                    <span className="text-muted-foreground">发布者:</span>
                    <div className="font-mono text-foreground truncate">
                      {cap.publishedBy ?? "—"}
                    </div>
                  </div>
                  {cap.publishedAt && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">发布时间:</span>
                      <span className="text-foreground ml-1">
                        {new Date(cap.publishedAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                  )}
                </div>

                {/* 高风险操作按钮（禁用） */}
                <div className="flex items-center gap-2 pt-2 border-t border-border/30">
                  <button
                    type="button"
                    disabled
                    title="需 ADMIN 权限，下一批次接入操作能力"
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground bg-muted/30 border border-border/30 cursor-not-allowed opacity-60"
                  >
                    <Archive className="size-3" />
                    Deprecate
                  </button>
                  <button
                    type="button"
                    disabled
                    title="需 ADMIN 权限，下一批次接入操作能力"
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground bg-muted/30 border border-border/30 cursor-not-allowed opacity-60"
                  >
                    <Trash2 className="size-3" />
                    Yank
                  </button>
                  <span className="text-[10px] text-hint ml-auto flex items-center gap-1">
                    <Shield className="size-3" />
                    需 ADMIN 权限，下一批次接入操作能力
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：Capability Registry（capability-registry.ts）→ GET /api/capabilities。Yank / Deprecate 操作需 ADMIN 权限，下一批次接入。
      </div>
      </div>
    </PageTransition>
  )
}