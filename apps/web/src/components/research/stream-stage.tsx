"use client"

/**
 * Stage 3: Stream（流式检索）
 *
 * 核心：单例 SSE 连接（CLAUDE.md §11.7 反模式 1）
 * - 进入 stage 时通过 EventSource 建立连接
 * - 切换 stage / 关闭 panel 时主动 close()
 * - 服务器聚合阶段完成后由 aggregator_done 事件触发 setStage("preview")
 *
 * 渲染：
 * - 子问题进度条（plan_ready 后渲染）
 * - 已检索来源网格（source_found 逐条进入）
 * - 错误展示
 *
 * 死亡螺旋防护（CLAUDE.md §14）：
 * - 1) dev 模式下跳过 EventSource（避免冷编译触发超时）
 * - 2) 用 ref 单例避免 React StrictMode 双调用导致两个连接
 */

import { useEffect, useRef, useState } from "react"
import {
  Loader2,
  CheckCircle2,
  AlertCircle,
  Globe,
  ExternalLink,
  Search,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import {
  useResearchStudioStore,
  dispatchStreamEvent,
} from "@/stores/research-studio-store"
import type {
  ResearchStreamEvent,
  ClarifyAnswer,
} from "@orrix/agent-os/event-contracts"

export function StreamStage() {
  const session = useResearchStudioStore((s) => s.session)
  const setStage = useResearchStudioStore((s) => s.setStage)
  const stream = session?.stream
  const plan = session?.plan
  const error = stream?.error

  // EventSource 单例 ref（避免 React StrictMode 双调用导致两连接）
  const eventSourceRef = useRef<EventSource | null>(null)
  // 心跳超时（防止无活动连接长时间挂着）
  const lastEventAtRef = useRef(Date.now())
  // 用户手动停止标志
  const manuallyClosedRef = useRef(false)

  // ─── SSE 连接生命周期 ─────────────────────────────────────────

  useEffect(() => {
    // 阶段 1：死亡螺旋防护（dev 模式禁用 SSE）
    if (process.env.NODE_ENV !== "production") {
      console.warn(
        "[research/stream] 开发模式下禁用 SSE，避免 dev 冷编译触发死亡螺旋（CLAUDE.md §14）。请用 `next build && next start` 验证生产体验。",
      )
      return
    }

    // 阶段 2：单例保护
    if (eventSourceRef.current) {
      // 已存在连接（StrictMode 双调用场景），不重复创建
      return
    }
    if (!session?.topic) return

    const answers = session.clarification?.answers ?? []
    const planId = session.plan?.planId

    const params = new URLSearchParams()
    params.set("topic", session.topic)
    params.set("answers", JSON.stringify(answers satisfies ClarifyAnswer[]))
    if (planId) params.set("plan_id", planId)
    if (session.language) params.set("language", session.language)
    if (session.industryId) params.set("industry_id", session.industryId)

    const es = new EventSource(
      `/api/search/research/stream?${params.toString()}`,
      { withCredentials: true },
    )
    eventSourceRef.current = es
    manuallyClosedRef.current = false
    lastEventAtRef.current = Date.now()

    // 通用 onmessage（Python service 输出 `data: {"event": "...", ...}`，无独立 event 字段）
    es.onmessage = (msgEvent) => {
      lastEventAtRef.current = Date.now()
      try {
        const parsed = JSON.parse(msgEvent.data) as ResearchStreamEvent
        dispatchStreamEvent(parsed)
        // aggregator_done 自动切到 preview（store.setSynthesis 内已 setStage("preview")）
      } catch (parseErr) {
        console.warn("[research/stream] 事件解析失败", { data: msgEvent.data.slice(0, 200), parseErr })
      }
    }

    es.onerror = () => {
      // 区分"用户主动关闭"与"真实连接错误"
      if (manuallyClosedRef.current || es.readyState === EventSource.CLOSED) {
        return
      }
      // EventSource 默认会自动重连；这里只记录状态，不主动干预
      console.warn("[research/stream] SSE 连接异常，浏览器将自动重连", { readyState: es.readyState })
    }

    return () => {
      // 卸载时清理
      manuallyClosedRef.current = true
      if (eventSourceRef.current) {
        eventSourceRef.current.close()
        eventSourceRef.current = null
      }
    }
    // 依赖：仅在 session.topic 变化时重连（避免 store 更新时拆连）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.topic])

  // ─── 渲染分支 ──────────────────────────────────────────────

  // dev 模式提示
  if (process.env.NODE_ENV !== "production") {
    return (
      <div className="p-6 text-center">
        <div className="text-sm font-medium text-foreground mb-2">开发模式禁用 SSE</div>
        <div className="text-xs text-muted-foreground mb-4">
          为避免 dev 冷编译触发「Failed to fetch」死亡螺旋（CLAUDE.md §14），
          <br />
          流式连接仅在生产模式启用。
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setStage("preview")}
        >
          跳过到报告预览（演示用）
        </Button>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-6">
        <div className="flex items-start gap-3 p-4 rounded-lg border border-destructive/30 bg-destructive/5">
          <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-destructive">深度研究失败</div>
            <div className="text-xs text-muted-foreground mt-1">
              {error.message}（{error.code}）
            </div>
            <div className="flex gap-2 mt-3">
              <Button variant="outline" size="sm" onClick={() => setStage("plan")}>
                返回方案调整
              </Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const subQueries = stream?.subQueries ?? plan?.outline.map((s) => s.title) ?? []
  const completed = stream?.completedSubQueries ?? []
  const foundSources = stream?.foundSources ?? []

  return (
    <div className="flex flex-col">
      {/* 子问题进度 */}
      {subQueries.length > 0 && (
        <div className="px-5 py-4 border-b border-border/60 bg-muted/20">
          <div className="flex items-center gap-2 mb-3">
            <Search className="size-3.5 text-primary" />
            <div className="text-xs font-medium text-foreground">研究子问题进度</div>
            <div className="text-[11px] text-muted-foreground ml-auto">
              {completed.length} / {subQueries.length}
            </div>
          </div>
          <div className="space-y-1.5">
            {subQueries.map((sq, i) => {
              const isCompleted = completed.includes(sq)
              const isActive = !isCompleted && completed.length === i
              return (
                <div
                  key={sq}
                  className={cn(
                    "flex items-center gap-2 px-3 py-1.5 rounded-md text-xs transition-colors",
                    isCompleted
                      ? "bg-success/10 text-success"
                      : isActive
                      ? "bg-primary/10 text-foreground"
                      : "bg-muted/50 text-muted-foreground",
                  )}
                >
                  {isCompleted ? (
                    <CheckCircle2 className="size-3.5 shrink-0" />
                  ) : isActive ? (
                    <Loader2 className="size-3.5 animate-spin shrink-0 text-primary" />
                  ) : (
                    <span className="inline-block size-3.5 rounded-full border border-current shrink-0" />
                  )}
                  <span className="truncate">{sq}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 已检索来源网格 */}
      <div className="px-5 py-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Globe className="size-3.5 text-primary" />
            <div className="text-xs font-medium text-foreground">已检索来源</div>
          </div>
          <Badge variant="secondary" className="text-[10px]">
            {foundSources.length} 条
          </Badge>
        </div>

        {foundSources.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <Loader2 className="size-5 text-primary animate-spin mb-2" />
            <div className="text-xs text-muted-foreground">
              等待 AI 助手开始检索…
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {foundSources.slice(-12).map((src) => (
              <a
                key={src.url}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block p-2.5 rounded-md border border-border bg-card hover:bg-accent/50 transition-colors"
              >
                <div className="flex items-start gap-2">
                  <div className="size-6 rounded bg-muted flex items-center justify-center shrink-0 text-[10px] font-bold text-muted-foreground">
                    {src.domain ? src.domain.slice(0, 1).toUpperCase() : "·"}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground line-clamp-1">
                      {src.title}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                      {src.summary}
                    </div>
                    <div className="text-[10px] text-muted-foreground/70 mt-1 flex items-center gap-1">
                      <span className="truncate">{src.domain}</span>
                      <ExternalLink className="size-2.5 shrink-0" />
                    </div>
                  </div>
                </div>
              </a>
            ))}
            {foundSources.length > 12 && (
              <div className="text-center text-[11px] text-muted-foreground pt-1">
                还有 {foundSources.length - 12} 条来源…
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
