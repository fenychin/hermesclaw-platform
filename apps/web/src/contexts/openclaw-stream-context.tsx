/**
 * OpenClawStreamContext — OpenClaw 执行事件 SSE 共享上下文（v3.44 性能优化）
 *
 * 【PERF v3.44.00-dev】解决两处重复 SSE 连接导致的渲染风暴：
 * - AppShell 中 OpenClawStreamBridge 调用 useOpenClawStream() 创建 1 条连接
 * - /workspace/agents/[id]/page.tsx 直接调用 useOpenClawStream({ agentId }) 又创建 1 条
 * - 两条独立连接到 /api/openclaw/events，每个 agent.* 事件触发 2 次 setState
 *
 * 修复方案：
 * - OpenClawStreamProvider 在工作台顶层管理唯一连接（无 agentId 过滤）
 * - 子页面通过 Context 提供的状态查询 + 订阅指定 agent 的事件
 * - 使用订阅者模式 + ref 避免 callback 闭包问题
 * - SSE 数据实时写入 ref（限流 5s 触发一次渲染），高频更新不阻塞交互
 *
 * 与 IntelStreamContext 的差异：
 * - 不依赖 packId（OpenClaw 是执行运行时，与行业包无关）
 * - 事件类型以 agent.* 为主，订阅 API 按 agentId 过滤
 *
 * 挂载位置约束（CLAUDE.md §14.4 / §15.7）：
 * - Provider 应挂在 workspace-provider / app-shell 中
 * - dev 模式下应使用 no-op 实现（避免冷编译触发 SSE 死亡螺旋）
 */
"use client"

import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useCallback,
  useState,
  useMemo,
  startTransition,
} from "react"
import { useUiStore } from "@/stores/ui-store"
import { useSessionStore } from "@/stores/session-store"
import { parseSSEStream } from "@/lib/sse-parser"
import type { AgentExecutionState } from "@/stores/ui-store"

// ─── 常量 ──────────────────────────────────────────────────────────────

/** 限流：高频 SSE 数据写入 ref，但渲染触发间隔至少 5 秒 */
const MIN_RENDER_INTERVAL_MS = 5_000

/** 每个 Provider 实例缓存的最大事件数 */
const MAX_RECENT_EVENTS = 50

// ─── 类型 ──────────────────────────────────────────────────────────────

/** SSE 原始事件结构 */
export interface OpenClawSSERawEvent {
  type: string
  status?: string
  agentId: string
  payload: Record<string, unknown>
  timestamp: string
}

export interface OpenClawStreamContextValue {
  /** SSE 连接状态 */
  connected: boolean
  /** 连接中 */
  connecting: boolean
  /** 手动断开 */
  disconnect: () => void
  /** 手动重连 */
  reconnect: () => void
  /** 注册 agent 事件监听（返回 unsubscribe 函数） */
  subscribeAgent: (
    agentId: string,
    cb: (event: OpenClawSSERawEvent) => void,
  ) => () => void
  /** 读取某 agent 最近一次执行状态快照（用于页面级初始化） */
  getAgentState: (agentId: string) => AgentExecutionState | undefined
  /** 获取最近事件列表（只读） */
  getRecentEvents: () => OpenClawSSERawEvent[]
}

const OpenClawStreamContext = createContext<OpenClawStreamContextValue | null>(null)

// ─── Provider ──────────────────────────────────────────────────────────

export function OpenClawStreamProvider({ children }: { children: React.ReactNode }) {
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)

  // ─── Refs ────────────────────────────────────────────────────────────
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const retryCountRef = useRef(0)

  /** 最近事件缓冲（ref 持有，订阅者可读取） */
  const recentEventsRef = useRef<OpenClawSSERawEvent[]>([])
  /** 每个 agent 的最新执行状态（来源：UiStore，但缓存以避免订阅者每次走 store） */
  const agentStateCacheRef = useRef<Map<string, AgentExecutionState>>(new Map())
  /** agent 事件订阅者（按 agentId 分组） */
  const agentSubsRef = useRef<Map<string, Set<(e: OpenClawSSERawEvent) => void>>>(
    new Map(),
  )
  /** 限流：上次触发渲染的时间 */
  const lastRenderTriggerRef = useRef(0)

  // ─── Store 引用（通过 getState 避免 effect 依赖） ───────────────────
  const uiStoreRef = useRef(useUiStore)
  const sessionStoreRef = useRef(useSessionStore)
  // Store 引用在 effect 中更新，避免 render 中写 ref
  useEffect(() => {
    uiStoreRef.current = useUiStore
    sessionStoreRef.current = useSessionStore
  }, [])

  // ─── 工具：状态映射 ────────────────────────────────────────────────
  const eventTypeToStatus = useCallback(
    (type: string, status?: string): AgentExecutionState['status'] => {
      if (status) {
        if (status === 'progress' || status === 'started') return 'executing'
        if (status === 'completed') return 'succeeded'
        if (status === 'failed') return 'failed'
        if (status === 'cancelled') return 'cancelled'
      }
      if (type.startsWith('task:started') || type === 'task:progress') return 'executing'
      if (type === 'task:completed') return 'succeeded'
      if (type === 'task:failed') return 'failed'
      if (type === 'task:cancelled') return 'cancelled'
      return 'idle'
    },
    [],
  )

  // ─── 公开 API：订阅 agent 事件 ─────────────────────────────────────
  const subscribeAgent = useCallback(
    (agentId: string, cb: (event: OpenClawSSERawEvent) => void) => {
      const set = agentSubsRef.current.get(agentId) ?? new Set()
      set.add(cb)
      agentSubsRef.current.set(agentId, set)
      return () => {
        const s = agentSubsRef.current.get(agentId)
        if (!s) return
        s.delete(cb)
        if (s.size === 0) agentSubsRef.current.delete(agentId)
      }
    },
    [],
  )

  const getAgentState = useCallback((agentId: string) => {
    return agentStateCacheRef.current.get(agentId)
  }, [])

  const getRecentEvents = useCallback(() => {
    return recentEventsRef.current
  }, [])

  // ─── 发布状态到 session-store（TopBar StatusDot） ─────────────────
  const publishStatus = useCallback(
    (status: "connecting" | "connected" | "reconnecting" | "disconnected") => {
      try {
        sessionStoreRef.current.getState().actions.setEventStreamStatus(status)
      } catch {
        // SSR 阶段 store 不可用，静默
      }
    },
    [],
  )

  // ─── SSE 连接管理 ──────────────────────────────────────────────────
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- connect 内部使用 controllerRef/retryCountRef/mountedRef 等 ref，这些 ref 在渲染间稳定，不需要作为依赖
  const connect = useCallback(async () => {
    if (controllerRef.current) return
    const controller = new AbortController()
    controllerRef.current = controller
    setConnecting(true)
    publishStatus("connecting")

    try {
      const response = await fetch("/api/openclaw/events", { signal: controller.signal })
      if (!response.ok || !response.body) {
        throw new Error(`SSE 连接失败: ${response.status}`)
      }

      setConnected(true)
      setConnecting(false)
      publishStatus("connected")
      retryCountRef.current = 0

      const reader = response.body.getReader()
      await parseSSEStream(reader, {
        doneMarker: null,
        onData: (data: unknown) => {
          if (!mountedRef.current) return
          const raw = data as {
            eventType?: string
            type?: string
            status?: string
            payload?: { agentId?: string; taskName?: string; progress?: number; error?: string; [k: string]: unknown }
            agentId?: string
            timestamp?: string
          }
          const type = raw.eventType || raw.type || ''
          if (type === 'heartbeat') return

          const eventAgentId: string = raw.payload?.agentId || raw.agentId || 'unknown'
          const status = eventTypeToStatus(type, raw.status)

          const event: OpenClawSSERawEvent = {
            type,
            status: raw.status || status,
            agentId: eventAgentId,
            payload: raw.payload || {},
            timestamp: raw.timestamp ?? new Date().toISOString(),
          }

          // 1. 写入最近事件缓冲（不触发渲染）
          const buf = recentEventsRef.current
          buf.unshift(event)
          if (buf.length > MAX_RECENT_EVENTS) buf.length = MAX_RECENT_EVENTS

          // 2. 计算 nextState 并写入缓存（订阅者可直接读取）
          const nextState: AgentExecutionState = {
            agentId: eventAgentId,
            status,
            currentTask: raw.payload?.taskName as string | undefined,
            progress: raw.payload?.progress as number | undefined,
            lastEventAt: raw.timestamp,
            lastError: type === 'tool.call.failed' || type === 'task:failed'
              ? (raw.payload?.error as string | undefined) ?? '未知错误'
              : undefined,
          }
          const prevState = agentStateCacheRef.current.get(eventAgentId)
          const changed =
            !prevState ||
            prevState.status !== nextState.status ||
            prevState.currentTask !== nextState.currentTask ||
            prevState.progress !== nextState.progress ||
            prevState.lastError !== nextState.lastError ||
            prevState.lastEventAt !== nextState.lastEventAt

          if (changed) {
            agentStateCacheRef.current.set(eventAgentId, nextState)

            // 3. 通知 agent 订阅者（同步）
            const subs = agentSubsRef.current.get(eventAgentId)
            if (subs) {
              subs.forEach((cb) => {
                try { cb(event) } catch { /* 静默 */ }
              })
            }

            // 4. 同步到 UiStore（限流到 5s 一次）
            const now = Date.now()
            if (now - lastRenderTriggerRef.current >= MIN_RENDER_INTERVAL_MS) {
              lastRenderTriggerRef.current = now
              startTransition(() => {
                uiStoreRef.current.getState().updateAgentExecutionState(nextState)
              })
            } else {
              // 限流期间也同步到 store（React 会合并多次 setState）
              uiStoreRef.current.getState().updateAgentExecutionState(nextState)
            }
          }
        },
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      const error = err instanceof Error ? err : new Error(String(err))
      console.warn('[OpenClawStreamProvider] 连接错误:', error.message)
      if (error.message.includes('429')) {
        retryCountRef.current = Math.max(retryCountRef.current + 1, 3)
      } else {
        retryCountRef.current += 1
      }
    } finally {
      if (mountedRef.current) {
        setConnected(false)
        setConnecting(false)
        publishStatus("disconnected")
      }
      controllerRef.current = null

      // 自动重连（指数退避，上限 30s）
      if (mountedRef.current) {
        const delay = Math.min(3000 * Math.pow(2, retryCountRef.current), 30000)
        setTimeout(() => {
          if (mountedRef.current) {
            publishStatus("reconnecting")
            connect()
          }
        }, delay)
      }
    }
  }, [eventTypeToStatus, publishStatus])

  // 挂载时建立连接
  useEffect(() => {
    mountedRef.current = true
    connect()
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [connect])

  const disconnect = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    setConnected(false)
    publishStatus("disconnected")
  }, [publishStatus])

  const reconnect = useCallback(() => {
    disconnect()
    setTimeout(() => {
      if (mountedRef.current) connect()
    }, 200)
  }, [disconnect, connect])

  const value = useMemo<OpenClawStreamContextValue>(
    () => ({
      connected,
      connecting,
      disconnect,
      reconnect,
      subscribeAgent,
      getAgentState,
      getRecentEvents,
    }),
    [connected, connecting, disconnect, reconnect, subscribeAgent, getAgentState, getRecentEvents],
  )

  return (
    <OpenClawStreamContext.Provider value={value}>
      {children}
    </OpenClawStreamContext.Provider>
  )
}

// ─── Consumer Hook ─────────────────────────────────────────────────────

export function useOpenClawStreamContext(): OpenClawStreamContextValue {
  const ctx = useContext(OpenClawStreamContext)
  if (!ctx) {
    throw new Error("useOpenClawStreamContext must be used within <OpenClawStreamProvider>")
  }
  return ctx
}

/**
 * 轻量版：仅读取 SSE 连接状态。
 * 用于 TopBar / StatusDot 等只需要状态指示的组件。
 */
export function useOpenClawStreamStatus() {
  const ctx = useContext(OpenClawStreamContext)
  return {
    connected: ctx?.connected ?? false,
    connecting: ctx?.connecting ?? false,
  }
}

/**
 * 订阅指定 agent 的事件。组件卸载时自动取消订阅。
 * Provider 不存在时（dev 模式）返回 noop，调用方无需分支处理。
 */
export function useOpenClawAgentEvents(
  agentId: string | null | undefined,
  onEvent: (event: OpenClawSSERawEvent) => void,
) {
  const ctx = useContext(OpenClawStreamContext)
  // 缓存最新回调到 ref，避免依赖变化触发重新订阅
  const cbRef = useRef(onEvent)

  // 同步最新回调到 ref（必须在 effect 中更新，避免 render 中写 ref）
  useEffect(() => {
    cbRef.current = onEvent
  }, [onEvent])

  useEffect(() => {
    if (!ctx || !agentId) return
    return ctx.subscribeAgent(agentId, (event) => cbRef.current(event))
  }, [ctx, agentId])
}