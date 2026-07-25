/**
 * /brain/supermemory —— Supermemory 集成状态面板（§L.12 批次 C P2.3）
 *
 * M11.2 阶段：仅展示状态契约 + 降级路径说明
 * 数据源：SupermemoryAdapter.getStatus()
 *
 * 治理对齐（AGENTS.md）：
 * - §6.1 RBAC：VIEWER 即可查看
 * - §3.5（v3.12）推理透明化：本面板是观察性 UI，不影响执行链路
 */
"use client"

import { useEffect, useState } from "react"
import {
  Database,
  Loader2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Cloud,
  Key,
  Layers,
  Sparkles,
  Code2,
  ArrowRight,
} from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"

interface SupermemoryStatus {
  available: boolean
  sdkInstalled: boolean
  apiKeyConfigured: boolean
  version: string
  implementationStage: "design-only" | "sdk-stub" | "remote-call" | "production"
}

const STAGE_LABEL: Record<SupermemoryStatus["implementationStage"], string> = {
  "design-only": "设计-only",
  "sdk-stub": "SDK Stub",
  "remote-call": "远程调用",
  "production": "生产",
}

const STAGE_COLOR: Record<SupermemoryStatus["implementationStage"], string> = {
  "design-only": "bg-amber-500/10 text-amber-600 border-amber-500/20",
  "sdk-stub": "bg-blue-500/10 text-blue-600 border-blue-500/20",
  "remote-call": "bg-violet-500/10 text-violet-600 border-violet-500/20",
  "production": "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
}

export default function SupermemoryPage() {
  const [status, setStatus] = useState<SupermemoryStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function fetchStatus() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/supermemory/status")
      const json = await res.json()
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message ?? json.message ?? "加载失败")
      }
      setStatus(json.data?.status ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchStatus()
  }, [])

  return (
    <PageTransition>
      {/* §L.19：统一"记忆体版式规范" —— max-w-7xl 居中 + py-6 px-6 留白 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Supermemory 集成"
          description="第三方 Supermemory 长期记忆同步层（当前 0% 实现，仅契约 + 状态查询）"
        />

        {error && (
          <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
            <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
            <div>
              <p className="text-sm text-destructive font-medium">加载失败</p>
              <p className="text-xs text-muted-foreground mt-1">{error}</p>
            </div>
          </div>
        )}

        {loading && (
          <div className="space-y-3">
            <SkeletonCard variant="card" />
            <SkeletonCard variant="card" />
          </div>
        )}

        {status && !loading && (
          <>
            {/* 主状态卡 */}
            <div
              className={cn(
                "rounded-xl border p-5",
                status.available
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-amber-500/30 bg-amber-500/5",
              )}
            >
              <div className="flex items-start gap-4">
                <div
                  className={cn(
                    "size-12 rounded-xl flex items-center justify-center",
                    status.available ? "bg-emerald-500/10" : "bg-amber-500/10",
                  )}
                >
                  {status.available ? (
                    <CheckCircle2 className="size-6 text-emerald-500" />
                  ) : (
                    <XCircle className="size-6 text-amber-500" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-foreground">
                      {status.available ? "Supermemory 可用" : "Supermemory 不可用"}
                    </h2>
                    <Badge variant="outline" className={cn("text-[10px]", STAGE_COLOR[status.implementationStage])}>
                      {STAGE_LABEL[status.implementationStage]}
                    </Badge>
                    <code className="text-[10px] text-hint font-mono">v{status.version}</code>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {status.available
                      ? "Supermemory 集成已就绪，可调用 ingest / retrieve"
                      : "当前实现阶段未集成 SDK，所有调用降级到本地 MemoryService"}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={fetchStatus}>
                  刷新
                </Button>
              </div>
            </div>

            {/* 状态检查项 */}
            <div className="grid grid-cols-3 gap-3">
              <StatusItem
                label="SDK 已安装"
                ok={status.sdkInstalled}
                icon={Code2}
                detail="supermemory SDK 是否在 node_modules"
              />
              <StatusItem
                label="API Key 配置"
                ok={status.apiKeyConfigured}
                icon={Key}
                detail="SUPERMEMORY_API_KEY 环境变量"
              />
              <StatusItem
                label="远程可用"
                ok={status.available}
                icon={Cloud}
                detail="Supermemory 服务可访问"
              />
            </div>

            {/* 4 阶段演进图 */}
            <div className="rounded-xl border border-border bg-card p-5">
              <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
                <Sparkles className="size-4 text-brand" />
                实现阶段演进
              </h3>
              <div className="space-y-2">
                {(
                  [
                    { stage: "design-only", label: "设计-only", desc: "当前阶段：契约定义 + 状态查询 stub", current: status.implementationStage === "design-only" },
                    { stage: "sdk-stub", label: "SDK Stub", desc: "集成 supermemory SDK 但所有调用为本地 mock", current: status.implementationStage === "sdk-stub" },
                    { stage: "remote-call", label: "远程调用", desc: "实际 HTTP 调用 Supermemory API", current: status.implementationStage === "remote-call" },
                    { stage: "production", label: "生产", desc: "完整降级路径 + 监控 + 审计留痕", current: status.implementationStage === "production" },
                  ] as const
                ).map((s, i, arr) => (
                  <div key={s.stage} className="flex items-start gap-3">
                    <div
                      className={cn(
                        "size-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5",
                        s.current
                          ? "bg-brand text-white"
                          : i < arr.findIndex((x) => x.current)
                            ? "bg-emerald-500 text-white"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {i + 1}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "text-xs font-medium",
                            s.current ? "text-brand" : "text-foreground",
                          )}
                        >
                          {s.label}
                        </span>
                        {s.current && (
                          <Badge variant="outline" className="text-[9px]">
                            当前
                          </Badge>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-0.5">{s.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 4 层 tier 说明 */}
            <div className="rounded-xl border border-border bg-card p-5">
              <h3 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                <Layers className="size-4 text-brand" />
                记忆层级 (SupermemoryTier)
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { tier: "session", label: "Session", desc: "session-level 上下文（M11 缺失：当前 session 结束即丢失）" },
                    { tier: "agent", label: "Agent", desc: "agent-level 经验沉淀" },
                    { tier: "project", label: "Project", desc: "project-level 知识资产" },
                    { tier: "org", label: "Org", desc: "org-level SOP 与企业知识库" },
                  ] as const
                ).map((t) => (
                  <div key={t.tier} className="rounded-lg border border-border/50 bg-accent/20 p-3">
                    <div className="flex items-center gap-1.5">
                      <code className="text-[10px] font-mono px-1 py-0.5 bg-brand/10 text-brand rounded">
                        {t.tier}
                      </code>
                      <span className="text-xs font-medium">{t.label}</span>
                    </div>
                    <p className="text-[10px] text-muted-foreground mt-1.5">{t.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* 降级路径 */}
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
              <h3 className="text-sm font-semibold text-amber-700 dark:text-amber-400 mb-2 flex items-center gap-2">
                <AlertCircle className="size-4" />
                降级路径说明（M11.2 当前行为）
              </h3>
              <p className="text-xs text-muted-foreground leading-relaxed">
                当 <code className="text-foreground">SupermemoryAdapter.getStatus().available === false</code> 时，
                所有 ingest / retrieve 调用返回 <code className="text-foreground">degraded</code> + <code className="text-foreground">degradedToLocal: true</code>。
                集成方应降级到 <code className="text-foreground">MemoryService</code>（本地 Prisma Memory 表），
                不允许因 Supermemory 不可用而中断业务流。
              </p>
            </div>

            {/* M12 升级路径 */}
            <div className="rounded-xl border border-border/50 bg-accent/20 p-4">
              <h3 className="text-sm font-semibold text-foreground mb-2 flex items-center gap-2">
                <ArrowRight className="size-4 text-brand" />
                M12 升级路径
              </h3>
              <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal pl-4">
                <li>实现 <code className="text-foreground">packages/openclaw-adapter/src/supermemory-client.ts</code>（OpenClaw 层 HTTP 调用）</li>
                <li>配置 <code className="text-foreground">SUPERMEMORY_API_KEY</code> 环境变量</li>
                <li>在 <code className="text-foreground">SupermemoryAdapter</code> 中替换 stub 为真实调用</li>
                <li>在 <code className="text-foreground">MemoryService.createMemory</code> 钩子中触发 ingest</li>
                <li>在 <code className="text-foreground">memoryRead</code> 中并行 retrieve + 合并去重</li>
              </ol>
            </div>
          </>
        )}

        {/* 契约版本 */}
        <div className="flex items-center justify-center gap-2 text-[10px] text-hint">
          <Database className="size-3" />
          <span>SUPERMEMORY_VERSION = "0.1.0-draft"</span>
          <span>·</span>
          <span>event-contracts/src/supermemory.ts</span>
        </div>
      </div>
    </PageTransition>
  )
}

function StatusItem({
  label,
  ok,
  icon: Icon,
  detail,
}: {
  label: string
  ok: boolean
  icon: React.ComponentType<{ className?: string }>
  detail: string
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Icon className={cn("size-3.5", ok ? "text-emerald-500" : "text-amber-500")} />
          <span className="text-xs font-medium">{label}</span>
        </div>
        {ok ? (
          <CheckCircle2 className="size-3.5 text-emerald-500" />
        ) : (
          <XCircle className="size-3.5 text-amber-500" />
        )}
      </div>
      <p className="text-[10px] text-muted-foreground mt-1.5">{detail}</p>
    </div>
  )
}
