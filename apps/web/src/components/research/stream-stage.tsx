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

import { useEffect, useRef } from "react"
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

// 看门狗阈值：Python 心跳 20s，90s 无任何帧 = 管道死亡（连续 3+ 次心跳未达）
const WATCHDOG_SILENT_MS = 90_000
const WATCHDOG_TICK_MS = 10_000
// EventSource 自动重连连续失败上限（成功收到任意帧即清零）
const MAX_RECONNECT_ERRORS = 10

export function StreamStage() {
  const session = useResearchStudioStore((s) => s.session)
  const setStage = useResearchStudioStore((s) => s.setStage)
  const stream = session?.stream
  const plan = session?.plan
  const error = stream?.error

  // EventSource 单例 ref（避免 React StrictMode 双调用导致两连接）
  const eventSourceRef = useRef<EventSource | null>(null)
  // 心跳超时基准（连接建立/收帧时写入；0 = 未连接。避免渲染期调用非纯函数 Date.now）
  const lastEventAtRef = useRef(0)
  // 用户手动停止标志
  const manuallyClosedRef = useRef(false)
  // 2026-09-01 连续重连失败计数（onmessage 成功收到任意帧即清零）
  const consecutiveErrorsRef = useRef(0)

  // ─── SSE 连接生命周期 ─────────────────────────────────────────

  useEffect(() => {
    // 修复（2026-08-30）：深研 SSE 是用户主动点「开始研究」后的一次性长流程连接，
    // 不同于 CLAUDE.md §14 所述的「页面挂载即自动连 SSE」被动连接（那是 useOpenClawStream 场景，
    // 会触发 dev 冷编译死亡螺旋）。深研用户主动触发，风险低，故 dev 也建立连接。
    // 防螺旋保障：单例 ref（StrictMode 双调用不重复建）+ onerror 仅记录不强制重连 + 卸载清理。

    // 阶段 1：单例保护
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
    // 2026-08-31 Phase 1 模型透传：openWith 已写入前端选中模型，SSE 代理层透传到 Python
    if (session.model) params.set("model", session.model)
    // 2026-09-01 断线续传：run_key = 会话 ID（StrictMode 重挂载也稳定），
    // 重连时 Python 运行注册表按 Last-Event-ID 续传事件，研究不重跑
    if (session.sessionId) params.set("run_key", session.sessionId)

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
      consecutiveErrorsRef.current = 0
      try {
        const parsed = JSON.parse(msgEvent.data) as ResearchStreamEvent
        dispatchStreamEvent(parsed)
        // 2026-09-01 终态主动 close：done/error 后服务端不再发帧，
        // 不关闭会让 EventSource 对终态流继续挂着甚至触发无意义重连
        if (parsed.event === "done" || parsed.event === "error") {
          manuallyClosedRef.current = true
          es.close()
          eventSourceRef.current = null
          return
        }
        // aggregator_done 自动切到 preview（store.setSynthesis 内已 setStage("preview")）
      } catch (parseErr) {
        console.warn("[research/stream] 事件解析失败", { data: msgEvent.data.slice(0, 200), parseErr })
      }
    }

    es.onerror = () => {
      // 区分"用户主动关闭"与"真实连接错误"
      if (manuallyClosedRef.current) return
      // readyState=CLOSED = 永久失败（HTTP 非 200/错误 MIME，典型：研究服务未启动时代理
      // 返回 502）。按 EventSource 规范此时浏览器【不会】自动重连，必须立即落错误态，
      // 否则 UI 假转圈直到 90s 看门狗兜底（2026-09-02 修复「看门狗超时」误报根因）
      if (es.readyState === EventSource.CLOSED) {
        manuallyClosedRef.current = true
        eventSourceRef.current = null
        console.error("[research/stream] 连接永久失败（服务未启动或网络错误），立即落错误态")
        dispatchStreamEvent({
          event: "error",
          code: "CONNECT",
          message: "无法建立研究流连接，请确认研究服务已启动",
          nextStep: "启动研究服务后点击「返回方案调整」重试",
          timestamp: new Date().toISOString(),
        })
        return
      }
      // readyState=CONNECTING = 浏览器自动重连中（携带 Last-Event-ID，Python 注册表续传），
      // onmessage 收到任意帧即清零计数；连续失败超上限则熔断关闭，
      // 防止对已死管道无限重连导致「转圈」假活
      consecutiveErrorsRef.current += 1
      if (consecutiveErrorsRef.current > MAX_RECONNECT_ERRORS) {
        console.error("[research/stream] 连续重连失败超上限，熔断关闭", {
          count: consecutiveErrorsRef.current,
        })
        manuallyClosedRef.current = true
        es.close()
        eventSourceRef.current = null
        dispatchStreamEvent({
          event: "error",
          code: "INTERNAL",
          message: "连接多次中断且未能自动恢复",
          nextStep: "请点击「返回方案调整」重新开始研究",
          timestamp: new Date().toISOString(),
        })
        return
      }
      console.warn("[research/stream] SSE 连接异常，浏览器将自动重连", {
        readyState: es.readyState,
        count: consecutiveErrorsRef.current,
      })
    }

    // 2026-09-01 看门狗：90s 无任何帧（心跳 20s）= 管道死亡（含代理空闲超时后
    // 未恢复的僵尸连接），强制关闭并落错误态，替代「无限转圈」
    const watchdog = setInterval(() => {
      const es2 = eventSourceRef.current
      if (!es2 || manuallyClosedRef.current) return
      const silentMs = Date.now() - lastEventAtRef.current
      if (silentMs <= WATCHDOG_SILENT_MS) return
      console.error("[research/stream] 看门狗超时：长时间无任何 SSE 帧，强制关闭", {
        silentMs,
        readyState: es2.readyState,
      })
      manuallyClosedRef.current = true
      es2.close()
      eventSourceRef.current = null
      dispatchStreamEvent({
        event: "error",
        code: "TIMEOUT",
        message: "研究流长时间无响应，已自动中断",
        nextStep: "请点击「返回方案调整」重试",
        timestamp: new Date().toISOString(),
      })
    }, WATCHDOG_TICK_MS)

    return () => {
      // 卸载时清理
      clearInterval(watchdog)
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
              {completed.length} / {subQueries.length} 个子问题 · 已完成 {subQueries.length > 0 ? Math.round((completed.length / subQueries.length) * 100) : 0}%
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
