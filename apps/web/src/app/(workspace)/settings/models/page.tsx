/**
 * M11.2 #11.2：Model Picker 配置页面（§L.9 P0.1）
 *
 * 复用 `/api/models`（已存在），纯前端页面 — 展示 4 个 LLM Provider 元数据。
 *
 * 治理对齐（AGENTS.md）：
 * - §2.1 Hermes 拥有 Model Router 策略权：UI 展示只读，**不允许在此页面直接改 Provider 配置**
 * - §6.2 审计必备：未来 Provider 启用/禁用应触发 model.route 审计
 * - §3.5 推理透明化：状态卡片清晰展示 active / stub，便于用户理解现状
 *
 * 前端认知路径（3 步决策闭环 — 任务 27 §）：
 * - "说" → 用户打开设置
 * - "出" → 4 个 Provider 卡片，按 active/stub 排序
 * - "用" → 点击 Provider 卡片查看详情 + env 配置提示
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState } from "react"
import { useSession } from "next-auth/react"
import { Cpu, CheckCircle2, AlertCircle, ExternalLink, RefreshCw, KeyRound, Zap, ShieldCheck } from "lucide-react"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { toast } from "sonner"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { useWorkspaceData } from "@/hooks/use-workspace"
import { isAdmin, type WorkspaceRole } from "@/lib/workspace-roles"
// 对话框模型单一数据源：Provider 卡片以同一口径展示产品名，杜绝两套命名漂移
import { SELECTABLE_MODELS } from "@/config/models"
// P0-4（2026-07-24）：合并原 /settings/system?section=model-routing 的可写配置
import { ModelRoutingSettings } from "@/app/(workspace)/settings/settings-page-client"

interface LlmProviderMeta {
  // 与服务端 LlmProvider (apps/web/src/lib/server/llm-provider.ts L76) 对齐：
  // anthropic / deepseek / minimax / openai / gemini / zai / moonshot
  id: "anthropic" | "deepseek" | "minimax" | "openai" | "gemini" | "zai" | "moonshot"
  displayName: string
  available: boolean
  maxContextWindow: number
  defaultModel: string
  status: "active" | "stub"
}

interface ModelsResponse {
  success: boolean
  data: {
    providers: LlmProviderMeta[]
    contractVersion: string
    generatedAt: string
  }
}

/** Provider 卡片图标配色（与 settings runtime pill 风格统一） */
const PROVIDER_ACCENT: Record<LlmProviderMeta["id"], string> = {
  anthropic: "from-warning/20 to-warning/5 border-warning/30",
  deepseek: "from-brand-blue/20 to-brand-blue/5 border-brand-blue/30",
  minimax: "from-brand/20 to-brand/5 border-brand/30",
  openai: "from-success/20 to-success/5 border-success/30",
  gemini: "from-info/20 to-info/5 border-info/30",
  zai: "from-purple-500/20 to-purple-500/5 border-purple-500/30",
  moonshot: "from-cyan-500/20 to-cyan-500/5 border-cyan-500/30",
}

/** Provider 文档/注册链接 */
const PROVIDER_LINKS: Record<LlmProviderMeta["id"], string> = {
  anthropic: "https://console.anthropic.com/",
  deepseek: "https://platform.deepseek.com/",
  minimax: "https://platform.minimaxi.com/",
  openai: "https://platform.openai.com/api-keys",
  gemini: "https://aistudio.google.com/app/apikey",
  zai: "https://open.bigmodel.cn/",
  moonshot: "https://platform.moonshot.cn/console/api-keys",
}

/** Provider 所需环境变量名（敏感信息防范 — §3.3.1 邮件密码前缀规则同款） */
const PROVIDER_ENV_KEY: Record<LlmProviderMeta["id"], string> = {
  anthropic: "ANTHROPIC_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  minimax: "MINIMAX_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  zai: "ZHIPU_API_KEY",
  moonshot: "MOONSHOT_API_KEY",
}

/**
 * 上游 API 模型名 → 对话框产品名（与 config/models.ts 的 apiModelId 反查）。
 * 同一 API 模型可能对应多个产品（如 deepseek-chat ← V4 Pro / V4 Flash），合并展示。
 * 命中失败时回退显示原始 API 模型名。
 */
const API_TO_DIALOG_MODEL: Record<string, string> = (() => {
  const map = new Map<string, string>()
  for (const m of SELECTABLE_MODELS) {
    const current = map.get(m.apiModelId)
    map.set(
      m.apiModelId,
      current ? `${current} / ${m.version}` : `${m.label} ${m.version}`,
    )
  }
  return Object.fromEntries(map)
})()

function dialogModelName(apiModel: string): string {
  return API_TO_DIALOG_MODEL[apiModel] ?? apiModel
}

export default function ModelsPage() {
  const { data: session } = useSession()
  const { members, isLoading: membersLoading } = useWorkspaceData()
  const currentRole = members.find(
    (m) => m.email === session?.user?.email,
  )?.role as WorkspaceRole | undefined
  const isAdminUser = isAdmin(currentRole ?? "VIEWER")

  const [data, setData] = useState<ModelsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchModels = async () => {
    // 等角色判定完成且为管理员后再拉取，避免非管理员请求被后端 403 拦截
    if (!session || membersLoading || !isAdminUser) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetchWithWorkspace("/api/models", { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = (await res.json()) as ModelsResponse
      setData(body)
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    // 等角色判定完成且为管理员后再拉取，避免非管理员请求被后端 403 拦截
    if (!session || membersLoading || !isAdminUser) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetchWithWorkspace("/api/models", { cache: "no-store" })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = (await res.json()) as ModelsResponse
        if (!cancelled) setData(body)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载失败")
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [session, membersLoading, isAdminUser])

  // 排序：active 在前 → available 在前
  const sortedProviders = data?.data.providers
    ? [...data.data.providers].sort((a, b) => {
        if (a.status !== b.status) return a.status === "active" ? -1 : 1
        if (a.available !== b.available) return a.available ? -1 : 1
        return 0
      })
    : []

  // ─── 权限守卫：邀约测试阶段仅管理员可访问 ───────────────────────────
  if (!session || membersLoading) {
    return (
      <PageTransition>
        <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6 animate-pulse">
          <div className="h-8 w-40 rounded bg-muted" />
          <div className="h-40 w-full rounded-lg bg-card border border-border" />
        </div>
      </PageTransition>
    )
  }

  if (!isAdminUser) {
    return (
      <PageTransition>
        <div className="w-full max-w-7xl mx-auto py-6 px-6">
          <PageHeader
            title="模型管理"
            description="LLM Provider 状态与模型路由配置"
          />
          <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3">
            <ShieldCheck className="size-8 text-muted-foreground mx-auto" />
            <div className="text-sm font-semibold">仅管理员可访问</div>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              模型路由当前处于邀约测试阶段，仅工作空间管理员可查看与配置，感谢理解。
            </p>
          </div>
        </div>
      </PageTransition>
    )
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Model Picker"
          description={`AI 模型 Provider 配置总览（${data ? data.data.providers.length : "—"} 个 Provider，${data ? sortedProviders.filter((p) => p.available).length : 0} 个已配置 Key 可用）`}
        />
        <div className="flex items-center justify-between">
          <div />
          <button
            onClick={() => void fetchModels()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 状态概览：4 个数字 */}
      {data && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard label="Provider 总数" value={data.data.providers.length} tone="info" />
          <StatCard
            label="已激活"
            value={data.data.providers.filter((p) => p.status === "active").length}
            tone="success"
          />
          <StatCard
            label="已配置 Key"
            value={data.data.providers.filter((p) => p.available).length}
            tone="success"
          />
          <StatCard
            label="Stub 占位"
            value={data.data.providers.filter((p) => p.status === "stub").length}
            tone="warning"
          />
        </div>
      )}

      {/* Provider 卡片网格 */}
      {error ? (
        <div className="border border-danger/20 bg-danger/5 rounded-lg p-4 text-xs text-danger flex items-start gap-2">
          <AlertCircle className="size-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">加载失败</div>
            <div className="mt-1 text-muted-foreground">{error}</div>
            <button onClick={() => void fetchModels()} className="mt-2 underline text-xs">
              重试
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {sortedProviders.map((p) => (
            <ProviderCard key={p.id} provider={p} />
          ))}
        </div>
      )}

      {/* 配置说明卡 */}
      <div className="border border-info/20 bg-info/5 rounded-lg p-4 text-[11px] text-muted-foreground space-y-2">
        <div className="flex items-start gap-2">
          <KeyRound className="size-4 text-info shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-foreground mb-1">Provider 启用方式</div>
            <p>
              Provider 通过环境变量启用。配置后重启服务即可生效（Next.js dev 模式下保存 <code className="px-1 bg-card rounded">.env.local</code> 自动 reload）。
            </p>
            <p className="mt-1">
              <b>注意：</b> 此页面只读展示，<b>不允许在 UI 中直接修改 Key</b>。所有 Provider 配置走 §3.3.1 邮件密码同款 env:PLACEHOLDER 前缀规则（仅存 env 变量名，不存明文）。
            </p>
            <p className="mt-1 text-[10px] text-muted-foreground/80">
              <b>Stub 占位</b>（OpenAI / Gemini）表示服务路由已实现但尚未接入真实调用；切换到 active 需要在 <code className="px-1 bg-card rounded">llm-provider.ts</code> 中实现 callLlmText / callLlmJson 调用逻辑。
            </p>
          </div>
        </div>
      </div>

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：<code className="px-1 bg-card rounded">listLlmProviders()</code>（apps/web/src/lib/server/llm-provider.ts）通过
        isProviderAvailable() 判定 env 是否配置。
        契约版本：{data?.data.contractVersion ?? "—"}（生成于 {data ? new Date(data.data.generatedAt).toLocaleString("zh-CN") : "—"}）。
      </div>

      {/* P0-4（2026-07-24）：合并原 /settings/system?section=model-routing 的可写路由配置 */}
      <div className="pt-6 border-t border-border/40">
        <ModelRoutingSettings />
      </div>
      </div>
    </PageTransition>
  )
}

// ============================================================
// 子组件
// ============================================================

function StatCard({
  label,
  value,
  tone,
}: {
  label: string
  value: number
  tone: "info" | "success" | "warning"
}) {
  const toneColor =
    tone === "success"
      ? "text-success"
      : tone === "warning"
      ? "text-warning"
      : "text-info"
  return (
    <div className="border border-border/50 rounded-lg p-3 bg-card">
      <div className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</div>
      <div className={cn("text-2xl font-bold mt-1 font-mono", toneColor)}>{value}</div>
    </div>
  )
}

function ProviderCard({ provider }: { provider: LlmProviderMeta }) {
  const isReady = provider.available && provider.status === "active"
  const accent = PROVIDER_ACCENT[provider.id]
  const envKey = PROVIDER_ENV_KEY[provider.id]

  /** 复制 env 变量名到剪贴板（方便用户粘到 .env.local） */
  const copyEnvName = () => {
    navigator.clipboard
      .writeText(envKey)
      .then(() => toast.success(`已复制 ${envKey} 到剪贴板`))
      .catch(() => toast.error("复制失败，请手动复制"))
  }

  return (
    <div
      data-testid={`model-card-${provider.id}`}
      className={cn(
        "relative overflow-hidden border rounded-2xl bg-card/30 hover:bg-card/60 transition-colors",
        "p-5 space-y-3",
        "bg-gradient-to-br",
        accent,
      )}
    >
      {/* 状态徽章 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {isReady ? (
            <CheckCircle2 className="size-4 text-success" />
          ) : (
            <AlertCircle className="size-4 text-warning" />
          )}
          <span
            className={cn(
              "text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded",
              isReady
                ? "bg-success/15 text-success"
                : provider.status === "stub"
                ? "bg-warning/15 text-warning"
                : "bg-muted text-muted-foreground",
            )}
          >
            {provider.status === "active" ? (provider.available ? "ready" : "no key") : "stub"}
          </span>
        </div>
        <a
          href={PROVIDER_LINKS[provider.id]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground transition-colors"
          title="获取 API Key"
        >
          <ExternalLink className="size-3.5" />
        </a>
      </div>

      {/* 标题 */}
      <div>
        <h3 className="text-base font-bold">{provider.displayName}</h3>
        <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
          {provider.id}
        </div>
      </div>

      {/* 元数据网格 */}
      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <div>
          <div className="text-muted-foreground text-[10px]">默认模型</div>
          <div className="font-mono mt-0.5">{dialogModelName(provider.defaultModel)}</div>
          {/* 产品名与 API 名不一致时补充说明（保证管理员口径与对话框一致） */}
          {dialogModelName(provider.defaultModel) !== provider.defaultModel && (
            <div className="text-[9px] text-muted-foreground/60 font-mono mt-0.5">
              API: {provider.defaultModel}
            </div>
          )}
        </div>
        <div>
          <div className="text-muted-foreground text-[10px]">上下文窗口</div>
          <div className="font-mono mt-0.5">
            {provider.maxContextWindow > 0
              ? `${(provider.maxContextWindow / 1000).toFixed(0)}K tokens`
              : "—"}
          </div>
        </div>
      </div>

      {/* 配置提示 / env 变量名 */}
      <div className="border-t border-border/30 pt-2 space-y-1">
        <div className="text-[10px] text-muted-foreground">环境变量（点击复制）</div>
        <button
          onClick={copyEnvName}
          className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded bg-background/50 hover:bg-background/80 text-[10px] font-mono transition-colors"
        >
          <span>{envKey}</span>
          <KeyRound className="size-3 opacity-50" />
        </button>
      </div>

      {/* 状态描述 */}
      {!provider.available && provider.status === "active" && (
        <div className="text-[10px] text-warning bg-warning/10 rounded px-2 py-1">
          ⚠️ 未配置 {envKey}，服务将回退到下一个可用 Provider
        </div>
      )}
      {provider.status === "stub" && (
        <div className="text-[10px] text-muted-foreground bg-muted/30 rounded px-2 py-1 flex items-start gap-1">
          <Zap className="size-3 shrink-0 mt-0.5" />
          <span>stub 占位 — 即使配置 Key 也未接入真实调用</span>
        </div>
      )}
    </div>
  )
}
