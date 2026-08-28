"use client"

/**
 * MemorySearchPanel —— topK 检索调试面板（原 /brain/memory-search 独立页收编）
 *
 * ⚠️ 2026-08-29 暂时下线：前端不再挂载本组件（UI 位置观感不佳，用户反馈），
 * 仅保留组件文件与后端数据链路（GET /api/brain/memory/search 不受影响）。
 * 恢复方式：在 app/brain/_components/memory-view.tsx 取消 import 注释，
 * 并按其 admin 视图注释中的双栏布局重新挂载。
 *
 * 功能：
 * 1. 跨短/中/长期记忆体的关键字 + 置信度评分检索调试（GET /api/brain/memory/search）
 * 2. topK / 类型筛选（调试用，不影响工作流执行链路——工作流 topK 由 MemoryPolicy 配置）
 *
 * 收编说明（2026-08-29，推荐方案落地）：
 * - 策略配置不在本面板——已由 MemoryRevisionPanel 覆盖（slider + 审批阈值 + 审计 trace），
 *   避免双入口漂移。
 * - 原计划挂在 /brain/memory 的管理员专属 Tab「策略与检索调试」下，现暂时下线。
 * - 检索当前为 db-keyword 模式，M12 升级为向量检索（pgvector / qdrant）后与生产链路同源。
 *
 * 三域归属：Hermes 控制域（§8.2 /brain 独立管道）
 */
import { useState } from "react"
import {
  Search,
  Loader2,
  AlertCircle,
  Sparkles,
  Tag,
  Database,
  Calendar,
  Hash,
  Brain,
  ArrowUp,
} from "lucide-react"
import { EmptyState } from "@/components/common/empty-state"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { toast } from "sonner"

interface TopKMatch {
  id: string
  type: "short" | "mid" | "long"
  summary: string
  contentPreview: string
  tags: string[]
  confidence: number
  source: string
  relatedProject?: string | null
  relatedAgent?: string | null
  projectId?: string | null
  version: number
  score: number
  updatedAt: string
}

interface TopKResponse {
  query: string
  topK: number
  totalCandidates: number
  matches: TopKMatch[]
  mode: string
  upgradeHint: string
}

const TYPE_LABEL: Record<TopKMatch["type"], string> = {
  short: "短期",
  mid: "中期",
  long: "长期",
}

const TYPE_COLOR: Record<TopKMatch["type"], string> = {
  short: "bg-amber-500/10 text-amber-600 border-amber-500/20",
  mid: "bg-blue-500/10 text-blue-600 border-blue-500/20",
  long: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
}

export function MemorySearchPanel() {
  const [query, setQuery] = useState("")
  const [topK, setTopK] = useState(10)
  const [typeFilter, setTypeFilter] = useState<"" | "short" | "mid" | "long">("")
  const [results, setResults] = useState<TopKResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasSearched, setHasSearched] = useState(false)

  async function handleSearch() {
    const q = query.trim()
    if (!q) {
      toast.error("请输入查询关键词")
      return
    }
    setLoading(true)
    setError(null)
    setHasSearched(true)
    try {
      const params = new URLSearchParams({ q, topK: String(topK) })
      if (typeFilter) params.set("type", typeFilter)
      const res = await fetchWithWorkspace(`/api/brain/memory/search?${params.toString()}`)
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(json.error ?? `HTTP ${res.status}`)
      }
      const json = (await res.json()) as TopKResponse
      setResults(json)
    } catch (err) {
      setError(err instanceof Error ? err.message : "检索失败")
      setResults(null)
    } finally {
      setLoading(false)
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") handleSearch()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Search className="size-4 text-brand" />
        <h3 className="text-sm font-semibold text-foreground">topK 检索调试</h3>
        <Badge variant="outline" className="text-[10px] ml-auto">
          调试用
        </Badge>
      </div>

      {/* 检索输入区 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="flex gap-2">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="输入关键词或问题（如：客户偏好、外贸术语、汇率）"
              className="pl-9"
              disabled={loading}
            />
          </div>
          <Button onClick={handleSearch} disabled={loading || !query.trim()}>
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Search className="size-3.5" />
            )}
            检索
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">topK</span>
          <div className="flex gap-1">
            {[5, 10, 20, 50].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setTopK(n)}
                className={cn(
                  "px-2 h-6 rounded-md border text-[10px] font-medium transition-colors",
                  topK === n
                    ? "bg-brand text-white border-brand"
                    : "bg-background border-border hover:bg-accent",
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="h-3 w-px bg-border mx-1" />
          <span className="text-muted-foreground">类型</span>
          <div className="flex gap-1">
            {(["", "short", "mid", "long"] as const).map((t) => (
              <button
                key={t || "all"}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={cn(
                  "px-2 h-6 rounded-md border text-[10px] font-medium transition-colors",
                  typeFilter === t
                    ? "bg-brand text-white border-brand"
                    : "bg-background border-border hover:bg-accent",
                )}
              >
                {t === "" ? "全部" : TYPE_LABEL[t]}
              </button>
            ))}
          </div>
        </div>

        <p className="text-[10px] text-hint">
          此处 topK 仅用于本面板调试；工作流执行时记忆检索的 topK 由上方「MemoryPolicy 策略配置」统一控制。
        </p>
      </div>

      {/* 错误状态 */}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-destructive font-medium">检索失败</p>
            <p className="text-xs text-muted-foreground mt-1">{error}</p>
          </div>
        </div>
      )}

      {/* 加载 */}
      {loading && (
        <div className="space-y-3">
          <SkeletonCard variant="card" />
          <SkeletonCard variant="card" />
        </div>
      )}

      {/* 检索结果统计 */}
      {results && !loading && (
        <div className="flex items-center justify-between rounded-xl border border-border bg-accent/30 px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Sparkles className="size-3.5 text-brand" />
            <span>
              共找到 <strong className="text-foreground">{results.matches.length}</strong> 条相关记忆
              {results.totalCandidates > 0 && (
                <span className="text-hint ml-1">（从 {results.totalCandidates} 条候选中 topK 排序）</span>
              )}
            </span>
          </div>
          <Badge variant="outline" className="text-[10px]">
            {results.mode}
          </Badge>
        </div>
      )}

      {/* 检索结果列表 */}
      {results && !loading && results.matches.length === 0 && hasSearched && (
        <EmptyState
          icon={Search}
          title="未找到匹配的记忆"
          description="尝试调整关键词，或放宽 topK 数量"
        />
      )}

      {results && !loading && results.matches.length > 0 && (
        <div className="space-y-3">
          {results.matches.map((m) => (
            <div
              key={m.id}
              className="rounded-xl border border-border bg-card p-4 hover:border-brand/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0 space-y-2">
                  {/* 标题行 */}
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className={cn("text-[10px]", TYPE_COLOR[m.type])}>
                      {TYPE_LABEL[m.type]}
                    </Badge>
                    <h4 className="text-sm font-semibold text-foreground truncate">
                      {m.summary}
                    </h4>
                    <span className="inline-flex items-center gap-0.5 px-1.5 h-5 rounded-md bg-brand/10 text-brand text-[10px] font-semibold">
                      <ArrowUp className="size-2.5" />
                      {m.score}
                    </span>
                  </div>

                  {/* 内容预览 */}
                  <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                    {m.contentPreview}
                  </p>

                  {/* 元数据 */}
                  <div className="flex flex-wrap items-center gap-3 text-[10px] text-hint">
                    <span className="inline-flex items-center gap-1">
                      <Database className="size-2.5" />
                      来源 {m.source}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Hash className="size-2.5" />
                      v{m.version} · 置信 {Math.round(m.confidence * 100)}%
                    </span>
                    {m.relatedProject && (
                      <span className="inline-flex items-center gap-1">
                        <Brain className="size-2.5" />
                        {m.relatedProject}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="size-2.5" />
                      {new Date(m.updatedAt).toLocaleString("zh-CN")}
                    </span>
                  </div>

                  {/* 标签 */}
                  {m.tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1">
                      <Tag className="size-2.5 text-hint" />
                      {m.tags.map((t) => (
                        <span
                          key={t}
                          className="px-1.5 h-4 rounded bg-accent/50 text-[10px] text-muted-foreground"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}

          {/* 升级提示 */}
          <p className="text-[10px] text-hint text-center pt-2">
            {results.upgradeHint}
          </p>
        </div>
      )}

      {/* 初始空态 */}
      {!hasSearched && !loading && (
        <EmptyState
          icon={Search}
          title="输入关键词开始检索"
          description="topK 检索基于 tag 完全匹配 + summary/content 关键字 + 置信度评分"
        />
      )}
    </div>
  )
}
