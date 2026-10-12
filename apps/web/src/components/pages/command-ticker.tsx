/**
 * CommandTicker — 全局命令滚动条
 *
 * 底部滚动显示最近的 Agent 执行摘要与关键事件。
 * 不在此组件做任何领域判断——只展示事件摘要。
 */
"use client"

import React, { useMemo, useState, useEffect } from "react"
import { intelEventBus } from "@/contexts/intel-event-bus"
import { useIndustryIntelStore } from "@/stores/industry-intel-store"

const MAX_TICKER_ITEMS = 10

/** flow.tick 事件负载（仅声明 Ticker 用到的可选字段） */
type FlowTickEvent = {
  capitalFlowIndex?: number
  timestamp?: string
}

/** signal 事件负载（仅声明 Ticker 用到的可选字段） */
type SignalEvent = {
  title?: string
  detectedAt?: string
}

function TickerLine({ text, timestamp }: { text: string; timestamp: string }) {
  const time = new Date(timestamp).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
  return (
    <span className="inline-flex items-center gap-2 text-[11px] text-muted-foreground font-mono whitespace-nowrap mx-4">
      <span className="text-muted-foreground/60">{time}</span>
      <span className="text-muted-foreground">{text}</span>
      <span className="text-muted-foreground/60">|</span>
    </span>
  )
}

export function CommandTicker() {
  // PERF(v3.42.05): 独立订阅事件总线——只收 flow.tick + signal
  const [flowTicks, setFlowTicks] = useState<FlowTickEvent[]>([])
  const [signals, setSignals] = useState<SignalEvent[]>([])
  useEffect(() => {
    const u1 = intelEventBus.on("flow.tick", (e) => {
      React.startTransition(() => {
        setFlowTicks(p => [...p.slice(-299), e as FlowTickEvent])
      })
    })
    const u2 = intelEventBus.on("signal", (e) => {
      // PERF(L3): startTransition 标记为低优先级，与 flow.tick 保持一致
      React.startTransition(() => setSignals(p => [e as SignalEvent, ...p].slice(0, 50)))
    })
    return () => { u1(); u2() }
  }, [])
  const agentHeartbeats = useIndustryIntelStore((s) => s.agentHeartbeats)
  const alerts = useIndustryIntelStore((s) => s.alerts)

  // 聚合最近事件生成滚动文本
  const tickerItems = useMemo(() => {
    const items: { text: string; timestamp: string }[] = []

    // 最近告警
    for (const alert of alerts.slice(0, 3)) {
      items.push({
        text: `⚠ ${alert.payload.threatLevel ?? "?"} ${alert.payload.title ?? "告警"}`,
        timestamp: alert.timestamp,
      })
    }

    // 最近 flow tick
    if (flowTicks.length > 0) {
      const latest = flowTicks[flowTicks.length - 1]
      items.push({
        text: `Flow: ${latest.capitalFlowIndex ?? "-"}`,
        timestamp: latest.timestamp ?? new Date().toISOString(),
      })
    }

    // 最近信号
    if (signals.length > 0) {
      items.push({
        text: `信号: ${signals[0].title}`,
        timestamp: signals[0].detectedAt ?? new Date().toISOString(),
      })
    }

    // Agent 心跳摘要
    const onlineAgents = Object.values(agentHeartbeats).filter(
      (a) => a.status === "online",
    )
    if (onlineAgents.length > 0) {
      items.push({
        text: `Agent在线: ${onlineAgents.map((a) => a.agentId).join(",")}`,
        timestamp: new Date().toISOString(),
      })
    }

    return items.slice(0, MAX_TICKER_ITEMS)
  }, [flowTicks, signals, agentHeartbeats, alerts])

  if (tickerItems.length === 0) return null

  return (
    <div
      className="fixed bottom-0 left-0 right-0 h-7 bg-background/90 backdrop-blur border-t border-border overflow-hidden z-40"
      aria-label="全局命令滚动条"
      role="marquee"
    >
      <div className="flex items-center h-full animate-marquee">
        {/* 重复两遍以实现无缝滚动 */}
        {[...tickerItems, ...tickerItems].map((item, i) => (
          <TickerLine key={i} text={item.text} timestamp={item.timestamp} />
        ))}
      </div>
    </div>
  )
}
