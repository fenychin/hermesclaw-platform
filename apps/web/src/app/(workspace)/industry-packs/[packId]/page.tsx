"use client"

import { useCallback, useEffect, useState } from "react"
import { useParams } from "next/navigation"
import Link from "next/link"
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Boxes,
  CheckCircle2,
  Database,
  Loader2,
  Play,
  Shield,
  Terminal,
  Workflow,
} from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { fetchWithWorkspace } from "@/lib/api-client"
import { cn } from "@/lib/utils"

interface ConsoleDetail {
  packId: string
  manifest: {
    name: string
    version: string
    industry: string
    description: string
    compatibleOsVersion: string
    compatibleRuntimeApi: string
    manifestVersion: string
    status: string
  }
  operations: Array<{
    operation: string
    method: "GET" | "POST"
    description: string
    automationLevel: string
    riskLevel: string
  }>
  schemaTables: string[]
  runtimeModuleCount: number
  assets: {
    agents: number
    workflows: number
    skills: number
    connectors: number
    dashboards: number
  }
  capabilityList: {
    agents: ConsoleCapabilityItem[]
    workflows: ConsoleCapabilityItem[]
    skills: ConsoleCapabilityItem[]
    connectors: ConsoleCapabilityItem[]
    dashboards: ConsoleCapabilityItem[]
  }
  installation: {
    id: string
    status: string
    packVersion: string
    installedAt: string | null
    capabilityCount: number
  } | null
  signature: {
    mode: string
    signed: boolean
    valid: boolean
    keyId?: string
    manifestHash?: string
    reason?: string
  }
}

interface ConsoleCapabilityItem {
  id: string
  name: string
  description: string
  status: string
  version: string
}

type InvokeResult = { status: number; data: unknown; at: number }

/** 包 → 可执行能力的功能台入口（调用发生在包的运行时面，控制台提供跳转） */
const CAPABILITY_SURFACE: Record<string, string> = {
  "industry-intelligence-v2": "/industry-intelligence",
  "foreign-trade": "/foreign-trade",
}

export default function PackConsolePage() {
  const params = useParams<{ packId: string }>()
  const packId = typeof params?.packId === "string" ? params.packId : ""
  const [detail, setDetail] = useState<ConsoleDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [invoking, setInvoking] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, InvokeResult>>({})
  const [expandedCap, setExpandedCap] = useState<string | null>(null)

  useEffect(() => {
    if (!packId) return
    let cancelled = false
    setLoading(true)
    fetchWithWorkspace(`/api/industry-packs/${encodeURIComponent(packId)}/detail`)
      .then(async (res) => {
        const json = await res.json().catch(() => null)
        if (cancelled) return
        if (!res.ok) {
          setError(json?.error?.message || json?.message || `加载失败（${res.status}）`)
          setDetail(null)
        } else {
          setDetail(json?.data ?? json)
          setError(null)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载失败")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [packId])

  const invoke = useCallback(
    async (operation: string, method: "GET" | "POST") => {
      setInvoking(operation)
      try {
        const res = await fetchWithWorkspace(
          `/api/pack-runtime/${encodeURIComponent(packId)}/${encodeURIComponent(operation)}`,
          {
            method,
            headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
            body: method === "POST" ? JSON.stringify({}) : undefined,
          },
        )
        const data = await res.json().catch(() => null)
        setResults((prev) => ({ ...prev, [operation]: { status: res.status, data, at: Date.now() } }))
      } catch (err) {
        setResults((prev) => ({
          ...prev,
          [operation]: {
            status: 0,
            data: { error: err instanceof Error ? err.message : "调用失败" },
            at: Date.now(),
          },
        }))
      } finally {
        setInvoking(null)
      }
    },
    [packId],
  )

  const installed = detail?.installation?.status === "installed"
  const signatureOk = detail?.signature.valid === true

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        <PageHeader
          title={detail ? `${detail.manifest.name} · 控制台` : "行业包控制台"}
          description="行业包通用控制台：operations 试调用、schema 表、资产与签名健康度（底座行业无关）"
          breadcrumb={[{ label: "行业包", href: "/industry-packs" }, { label: packId || "…" }]}
          actions={
            <Link
              href="/industry-packs"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="size-3.5" /> 返回行业包
            </Link>
          }
        />

        {loading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> 正在加载包控制台数据…
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <div className="font-medium">无法加载行业包控制台</div>
              <div className="text-xs opacity-80">{error}</div>
            </div>
          </div>
        )}

        {detail && !loading && !error && (
          <>
            {/* 概览 */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">安装状态</div>
                <div className={cn("mt-1 text-sm font-semibold", installed ? "text-success" : "text-muted-foreground")}>
                  {detail.installation ? detail.installation.status : "未安装"}
                </div>
                {detail.installation && (
                  <div className="mt-0.5 font-mono text-[10px] text-hint">
                    v{detail.installation.packVersion}
                    {detail.installation.installedAt
                      ? ` · ${new Date(detail.installation.installedAt).toLocaleDateString("zh-CN")}`
                      : ""}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">清单签名</div>
                <div
                  className={cn(
                    "mt-1 flex items-center gap-1.5 text-sm font-semibold",
                    signatureOk ? "text-success" : detail.signature.signed ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {signatureOk ? <CheckCircle2 className="size-3.5" /> : <Shield className="size-3.5" />}
                  {signatureOk ? "签名有效" : detail.signature.signed ? "签名异常" : "未签名"}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-hint">
                  {detail.signature.keyId ?? "mode=" + detail.signature.mode}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">Operations</div>
                <div className="mt-1 text-sm font-semibold text-foreground">{detail.operations.length}</div>
                <div className="mt-0.5 text-[10px] text-hint">runtimeModules {detail.runtimeModuleCount}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-[11px] text-muted-foreground">包 Schema 表</div>
                <div className="mt-1 text-sm font-semibold text-foreground">{detail.schemaTables.length}</div>
                <div className="mt-0.5 text-[10px] text-hint">
                  资产 {detail.assets.agents + detail.assets.workflows + detail.assets.skills} 项
                </div>
              </div>
            </div>

            {/* 元数据 */}
            <div className="rounded-lg border border-border bg-card p-5">
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
                <Boxes className="size-4 text-brand" /> 包元数据
              </div>
              <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{detail.manifest.description}</p>
              <div className="grid gap-2 text-xs text-muted-foreground md:grid-cols-2">
                <div>版本：<span className="font-mono text-foreground">{detail.manifest.version}</span></div>
                <div>行业：<span className="font-mono text-foreground">{detail.manifest.industry}</span></div>
                <div>OS 兼容：<span className="font-mono text-foreground">{detail.manifest.compatibleOsVersion}</span></div>
                <div>Runtime API：<span className="font-mono text-foreground">{detail.manifest.compatibleRuntimeApi}</span></div>
              </div>
            </div>

            {/* 已注册能力（分类列举 + 调用入口） */}
            {(() => {
              const groups = [
                { key: "agents" as const, label: "智能体" },
                { key: "skills" as const, label: "技能" },
                { key: "workflows" as const, label: "工作流" },
                { key: "connectors" as const, label: "连接器" },
                { key: "dashboards" as const, label: "看板" },
              ]
              const surfaceHref = packId ? CAPABILITY_SURFACE[packId] : undefined
              const totalCaps = groups.reduce((n, g) => n + (detail.capabilityList[g.key]?.length ?? 0), 0)
              return (
                <div className="rounded-lg border border-border bg-card p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Workflow className="size-4 text-brand" /> 已注册能力
                      <span className="rounded-full bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {totalCaps} 项
                      </span>
                    </div>
                    {surfaceHref && totalCaps > 0 && (
                      <Link
                        href={surfaceHref}
                        className="inline-flex items-center gap-1 rounded-lg border border-brand/30 bg-brand/5 px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand/10 transition-colors"
                      >
                        进入功能台（调用入口）<ArrowRight className="size-3.5" />
                      </Link>
                    )}
                  </div>
                  {totalCaps === 0 ? (
                    <div className="text-xs leading-relaxed text-muted-foreground">
                      该包未声明可执行能力（智能体 / 工作流 / 技能 / 连接器 / 看板均为空）——纯内容模板库，无可调用功能。
                    </div>
                  ) : (
                    <div className="grid gap-4 md:grid-cols-2">
                      {groups.map((g) => {
                        const items = detail.capabilityList[g.key] ?? []
                        if (items.length === 0) return null
                        return (
                          <div key={g.key} className="rounded-lg border border-border/60 bg-muted/20 p-3">
                            <div className="mb-2 flex items-center justify-between">
                              <span className="text-xs font-semibold text-foreground">{g.label}</span>
                              <span className="font-mono text-[10px] text-hint">{items.length}</span>
                            </div>
                            <div className="flex flex-col gap-1">
                              {items.map((item) => {
                                const expanded = expandedCap === `${g.key}:${item.id}`
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() => setExpandedCap(expanded ? null : `${g.key}:${item.id}`)}
                                    className={cn(
                                      "rounded-md border px-2.5 py-1.5 text-left transition-colors",
                                      expanded
                                        ? "border-brand/30 bg-brand/5"
                                        : "border-border/60 bg-card hover:border-border",
                                    )}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="truncate text-xs font-medium text-foreground">{item.name}</span>
                                      <span
                                        className={cn(
                                          "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium",
                                          item.status === "active"
                                            ? "bg-success/10 text-success"
                                            : "bg-muted text-muted-foreground",
                                        )}
                                      >
                                        {item.status}
                                      </span>
                                    </div>
                                    {expanded && (
                                      <div className="mt-1.5 border-t border-border/50 pt-1.5">
                                        {item.description && (
                                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                                            {item.description}
                                          </p>
                                        )}
                                        <div className="mt-1 flex items-center gap-3 font-mono text-[10px] text-hint">
                                          <span>v{item.version}</span>
                                          <span className="truncate">{item.id}</span>
                                        </div>
                                        {surfaceHref && (
                                          <div className="mt-1.5">
                                            <Link
                                              href={surfaceHref}
                                              className="inline-flex items-center gap-1 text-[11px] font-medium text-brand hover:underline"
                                            >
                                              调用 <ArrowRight className="size-3" />
                                            </Link>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })()}

            {/* Operations */}
            <div className="rounded-lg border border-border bg-card p-5">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
                <Terminal className="size-4 text-brand" /> Operations（可试调用）
              </div>
              {detail.operations.length === 0 ? (
                <div className="text-xs text-muted-foreground">该包未声明 operations[]。</div>
              ) : (
                <div className="flex flex-col divide-y divide-border/60">
                  {detail.operations.map((op) => {
                    const result = results[op.operation]
                    return (
                      <div key={op.operation} className="flex flex-col gap-2 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                "rounded px-1.5 py-0.5 font-mono text-[10px]",
                                op.method === "GET"
                                  ? "bg-info/10 text-info border border-info/20"
                                  : "bg-warning/10 text-warning border border-warning/20",
                              )}
                            >
                              {op.method}
                            </span>
                            <span className="font-mono text-xs text-foreground">{op.operation}</span>
                            <span className="text-[10px] text-hint">
                              {op.automationLevel} / risk {op.riskLevel}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => invoke(op.operation, op.method)}
                            disabled={invoking !== null}
                            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-brand hover:border-brand/30 transition-colors disabled:opacity-50"
                          >
                            {invoking === op.operation ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Play className="size-3" />
                            )}
                            试调用
                          </button>
                        </div>
                        {op.description && (
                          <div className="text-[11px] text-muted-foreground">{op.description}</div>
                        )}
                        {result && (
                          <pre className="max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-[10px] leading-relaxed text-muted-foreground">
                            {`HTTP ${result.status}\n`}
                            {JSON.stringify(result.data, null, 2)}
                          </pre>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Schema + 资产 */}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-border bg-card p-5">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Database className="size-4 text-brand" /> Schema 表（{detail.schemaTables.length}）
                </div>
                {detail.schemaTables.length === 0 ? (
                  <div className="text-xs text-muted-foreground">该包未声明 schemaDeclarations[]。</div>
                ) : (
                  <div className="flex max-h-64 flex-wrap gap-1.5 overflow-auto">
                    {detail.schemaTables.map((table) => (
                      <span
                        key={table}
                        className="rounded border border-border bg-muted/30 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                      >
                        {table}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-lg border border-border bg-card p-5">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Workflow className="size-4 text-brand" /> 资产 / 安装记录
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                  <div>智能体：<span className="text-foreground">{detail.assets.agents}</span></div>
                  <div>工作流：<span className="text-foreground">{detail.assets.workflows}</span></div>
                  <div>技能：<span className="text-foreground">{detail.assets.skills}</span></div>
                  <div>连接器：<span className="text-foreground">{detail.assets.connectors}</span></div>
                  <div>看板：<span className="text-foreground">{detail.assets.dashboards}</span></div>
                  <div>
                    已注册能力：
                    <span className="text-foreground">{detail.installation?.capabilityCount ?? 0}</span>
                  </div>
                </div>
                {detail.installation && (
                  <div className="mt-3 border-t border-border/60 pt-2 font-mono text-[10px] text-hint">
                    installationId: {detail.installation.id}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </PageTransition>
  )
}
