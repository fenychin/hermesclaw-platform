"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, Boxes, Cable, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { fetchWithWorkspace } from "@/lib/api-client";
import { cn } from "@/lib/utils";

interface CircuitState {
  key: string;
  failures: number;
  openedAt: number | null;
  lastError: string | null;
  successes: number;
  calls: number;
}

interface HealthSnapshot {
  generatedAt: string
  contractVersion: string
  status: "ok" | "degraded" | "unknown"
  circuits: CircuitState[]
  connectors: { total: number; byStatus: Record<string, number>; byHealth: Record<string, number> }
  skills: { total: number; bySource: Record<string, number>; byStatus: Record<string, number> }
  mcp: { servers: number; ok: number; failed: number; lastCheckedAt: string | null }
  externalPlugins: { installedSkills: number }
}

const STATUS_STYLE: Record<HealthSnapshot["status"], string> = {
  ok: "text-success",
  degraded: "text-warning",
  unknown: "text-muted-foreground",
}

export default function IntegrationsHealthPage() {
  const [snapshot, setSnapshot] = useState<HealthSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchWithWorkspace("/api/integrations/health")
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        setError(json?.error?.message ?? json?.error ?? `HTTP ${res.status}`)
        setSnapshot(null)
      } else {
        setSnapshot(json?.data ?? json)
        setError(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载集成健康失败")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title="集成健康"
          description="智慧大脑第三方集成状态：连接器 / 技能 / MCP / 外部插件与熔断器（只读诊断，无外部网络调用）"
          actions={
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> 刷新
            </button>
          }
        />

        {loading && !snapshot && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在加载集成健康…
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-medium">无法获取集成健康状态</div>
              <div className="text-xs opacity-80">{error}</div>
            </div>
          </div>
        )}

        {snapshot && (
          <>
            <div className="grid gap-3 md:grid-cols-4">
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">总体状态</div>
                <div className={cn("mt-1 flex items-center gap-1.5 text-sm font-semibold", STATUS_STYLE[snapshot.status])}>
                  <ShieldCheck className="size-3.5" /> {snapshot.status}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-hint">contract {snapshot.contractVersion}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">连接器</div>
                <div className="mt-1 text-sm font-semibold text-foreground">{snapshot.connectors.total}</div>
                <div className="mt-0.5 text-[10px] text-hint">
                  {Object.entries(snapshot.connectors.byHealth).map(([k, v]) => `${k}:${v}`).join(" · ") || "无心跳数据"}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">技能</div>
                <div className="mt-1 text-sm font-semibold text-foreground">{snapshot.skills.total}</div>
                <div className="mt-0.5 text-[10px] text-hint">
                  {Object.entries(snapshot.skills.bySource).map(([k, v]) => `${k}:${v}`).join(" · ")}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">MCP Server</div>
                <div className="mt-1 text-sm font-semibold text-foreground">
                  {snapshot.mcp.servers}（ok {snapshot.mcp.ok} / failed {snapshot.mcp.failed}）
                </div>
                <div className="mt-0.5 text-[10px] text-hint">
                  {snapshot.mcp.lastCheckedAt ? new Date(snapshot.mcp.lastCheckedAt).toLocaleString("zh-CN") : "尚未巡检"}
                </div>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-border bg-card p-5">
                <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Cable className="size-4 text-brand" /> 熔断器状态
                </div>
                {snapshot.circuits.length === 0 ? (
                  <div className="text-xs text-muted-foreground">暂无熔断记录（所有第三方调用正常或尚未调用）。</div>
                ) : (
                  <div className="space-y-2">
                    {snapshot.circuits.map((c) => (
                      <div key={c.key} className="flex items-center justify-between rounded-md border border-border/60 px-3 py-2 text-xs">
                        <span className="font-mono text-muted-foreground">{c.key}</span>
                        <span className={cn(c.openedAt ? "text-destructive" : "text-muted-foreground")}>
                          {c.openedAt ? "OPEN" : "CLOSED"} · calls {c.calls} / fail {c.failures}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-border bg-card p-5">
                <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Boxes className="size-4 text-brand" /> 外部插件 / 技能
                </div>
                <div className="space-y-2 text-xs text-muted-foreground">
                  <div className="flex justify-between"><span>外部插件已安装技能</span><span className="text-foreground">{snapshot.externalPlugins.installedSkills}</span></div>
                  <div className="flex justify-between"><span>技能总数</span><span className="text-foreground">{snapshot.skills.total}</span></div>
                  <div className="flex justify-between"><span>连接器总数</span><span className="text-foreground">{snapshot.connectors.total}</span></div>
                </div>
                <div className="mt-3 border-t border-border/60 pt-2 font-mono text-[10px] text-hint">
                  generatedAt: {new Date(snapshot.generatedAt).toLocaleString("zh-CN")}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
              <Activity className="size-3.5" /> 说明：本面板只读；第三方调用统一走超时/重试/熔断（runIntegrationCall），
              熔断打开时对应集成会在冷却后半开放行。
            </div>
          </>
        )}
      </div>
    </PageTransition>
  )
}
