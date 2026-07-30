/**
 * useAgentHeartbeat — Agent 心跳状态管理 Hook
 *
 * 初始化 Agent 心跳状态、检测离线 Agent、提供状态摘要。
 * 不发起请求——心跳状态由 useIntelStream 通过 SSE 事件更新。
 *
 * 数据链闭环：isDemo 基于 store 中是否有真实心跳事件动态判断，
 * 不再硬编码为 true。当所有 Agent 仍为初始 offline 且无 lastHeartbeatAt 时为 demo。
 */
"use client"

import { useEffect, useMemo } from "react"
import { useIndustryIntelStore } from "@/stores/industry-intel-store"
import type { AgentHeartbeatState } from "@/types/industry-intel"

const DEFAULT_AGENTS: AgentHeartbeatState[] = [
  { agentId: "A1", label: "态势", status: "offline", lastHeartbeatAt: null, heartbeatIntervalMs: 30_000, automationLevel: "L2" },
  { agentId: "A2", label: "数据流", status: "offline", lastHeartbeatAt: null, heartbeatIntervalMs: 3_000, automationLevel: "L1" },
  { agentId: "A3", label: "星云", status: "offline", lastHeartbeatAt: null, heartbeatIntervalMs: 300_000, automationLevel: "L2" },
  { agentId: "A4", label: "沙盘", status: "offline", lastHeartbeatAt: null, heartbeatIntervalMs: 0, automationLevel: "L1" },
  { agentId: "A5", label: "进化", status: "offline", lastHeartbeatAt: null, heartbeatIntervalMs: 3_600_000, automationLevel: "L2" },
]

interface UseAgentHeartbeatReturn {
  heartbeats: Record<string, AgentHeartbeatState>
  /** 在线 Agent 数量 */
  onlineCount: number
  /** 离线 Agent 列表（超过 3 倍心跳间隔未收到心跳） */
  offlineAgents: AgentHeartbeatState[]
  /** 所有 Agent 心跳列表（数组形式） */
  agentList: AgentHeartbeatState[]
  /** 是否为演示模式：store 中所有 Agent 仍为初始 offline 状态时为 true，收到任意真实心跳后为 false */
  isDemo: boolean
}

export function useAgentHeartbeat(): UseAgentHeartbeatReturn {
  const heartbeats = useIndustryIntelStore((s) => s.agentHeartbeats)

  // 首次挂载时初始化默认心跳状态
  useEffect(() => {
    const store = useIndustryIntelStore.getState()
    const initialized: Record<string, AgentHeartbeatState> = {}
    for (const agent of DEFAULT_AGENTS) {
      initialized[agent.agentId] = store.agentHeartbeats[agent.agentId] ?? agent
    }
    if (Object.keys(store.agentHeartbeats).length === 0) {
      store.setAgentHeartbeats(initialized)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 定期检测离线 Agent（10s 检查一次）
  // PERF(v3.42.05): 使用 getState() 避免 updateAgentHeartbeat 引用变化导致 interval 重建
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now()
      const store = useIndustryIntelStore.getState()
      for (const agent of DEFAULT_AGENTS) {
        const state = store.agentHeartbeats[agent.agentId]
        if (!state || state.heartbeatIntervalMs === 0) continue // user-initiated 的 Agent 不检查离线
        const lastAt = state.lastHeartbeatAt ? new Date(state.lastHeartbeatAt).getTime() : 0
        const timeoutMs = state.heartbeatIntervalMs * 3
        if (now - lastAt > timeoutMs && state.status === "online") {
          store.updateAgentHeartbeat(agent.agentId, { status: "degraded" })
        }
      }
    }, 10_000)
    return () => clearInterval(interval)
  }, [])

  const agentList = useMemo(
    () => DEFAULT_AGENTS.map((def) => heartbeats[def.agentId] ?? def),
    [heartbeats],
  )

  const onlineCount = useMemo(
    () => agentList.filter((a) => a.status === "online").length,
    [agentList],
  )

  const offlineAgents = useMemo(
    () => agentList.filter((a) => a.status === "offline"),
    [agentList],
  )

  // 数据链闭环：isDemo 基于 store 中是否有真实心跳事件判断
  // 当所有 Agent 仍为初始 offline 且无 lastHeartbeatAt 时为 demo
  // 任意 Agent 收到过心跳（lastHeartbeatAt 非空）即为非 demo 模式
  const isDemo = useMemo(
    () => agentList.every((a) => a.lastHeartbeatAt === null),
    [agentList],
  )

  return { heartbeats, onlineCount, offlineAgents, agentList, isDemo }
}
