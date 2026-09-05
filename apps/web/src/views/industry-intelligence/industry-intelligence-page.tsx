/**
 * IndustryIntelligencePage — 行业情报中心大屏页面
 *
 * 五板块布局（16/20/28/20/16），顶栏 + 面板 + 全局浮层。
 *
 * PERF(v3.42.05): 移除 IntelStreamProvider Context 推送模式。
 * 改用 IntelEventBus 事件总线——各面板独立订阅自己关心的 SSE 事件，
 * 互不触发对方重渲染。彻底消除"一个 flow tick → 8 个面板全重渲染"问题。
 *
 * 数据链闭环：移除 DEFAULT_INDUSTRIES 单元素占位（行业切换下拉只有 1 个选项 = 虚拟入口）。
 * 当前 packId 由 store 直接初始化为 industry-intelligence-v2，避免单选项下拉误导用户。
 * 当未来支持多行业包时，从行业包列表 API 动态加载 industryOptions。
 */
"use client"

import React, { useEffect } from "react"
import { IntelTopBar } from "@/components/pages/industry-intel-topbar"
import { Panel1StrategicAwareness } from "@/components/pages/panel-1-strategic-awareness"
import { Panel2DataFlux } from "@/components/pages/panel-2-data-flux"
import { Panel3NebulaCoreMap } from "@/components/pages/panel-3-nebula-core-map"
import { Panel4SimulationSandbox } from "@/components/pages/panel-4-simulation-sandbox"
import { Panel5EvolutionCore } from "@/components/pages/panel-5-evolution-core"
import { ThreatAlertModal } from "@/components/pages/threat-alert-modal"
import { CommandTicker } from "@/components/pages/command-ticker"
import { useIndustryIntelStore } from "@/stores/industry-intel-store"
import { useAgentHeartbeat } from "@/hooks/use-agent-heartbeat"

// 当前仅支持单一行业包（industry-intelligence-v2），不暴露单选项下拉（虚拟入口）
// 未来支持多行业包时，从 /api/industry-packs 动态加载 options
const ACTIVE_INDUSTRY_PACK_ID = "industry-intelligence-v2"

export default function IndustryIntelligencePage() {
  const setActiveIndustry = useIndustryIntelStore((s) => s.setActiveIndustry)
  const activeIndustryId = useIndustryIntelStore((s) => s.activeIndustryId)

  useEffect(() => {
    if (!activeIndustryId) setActiveIndustry(ACTIVE_INDUSTRY_PACK_ID)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useAgentHeartbeat()

  return (
    <div className="flex flex-col h-[calc(100dvh-3rem)] bg-background text-foreground" role="main" aria-label="行业舆情">
      <IntelTopBar />

      <div className="flex-1 min-h-0 flex gap-2 px-4 py-3 overflow-hidden pb-8">
        <div className="flex-[16] min-w-0 min-h-0"><Panel1StrategicAwareness /></div>
        <div className="flex-[20] min-w-0 min-h-0"><Panel2DataFlux /></div>
        <div className="flex-[28] min-w-0 min-h-0"><Panel3NebulaCoreMap /></div>
        <div className="flex-[20] min-w-0 min-h-0"><Panel4SimulationSandbox /></div>
        <div className="flex-[16] min-w-0 min-h-0"><Panel5EvolutionCore /></div>
      </div>

      <ThreatAlertModal />
      <CommandTicker />
    </div>
  )
}
