/**
 * 智能体（Agent）领域类型
 * —— 对应 PRD 10.4 智能体中心，定义数字员工的完整数据结构
 */

import type { AutomationLevel } from "@orrix/agent-os/event-contracts"

export type AgentStatus = 'running' | 'idle' | 'error' | 'paused'
/**
 * 智能体来源词汇表（统一口径，2026-09-07）：
 *   pack    —— 行业包安装产物（installPack 直写，个人账户的唯一预装来源）
 *   fleet   —— 标准编队部署产物（fleet-service 直写，套餐对齐的主/子 Agent，2026-10-17）
 *   custom  —— 用户自建
 *   demo    —— seed 演示假数据，非用户真实资产，UI 单列分组、不打「官方」标
 *   builtin / industry —— 历史遗留值，仅存量数据读取，不再有新写入
 */
export type AgentSource = 'builtin' | 'custom' | 'industry' | 'pack' | 'fleet' | 'demo'
export type { AutomationLevel }

/**
 * Harness 治理状态（从最新 HarnessProposal.status 派生）。
 * "none" 表示该 Agent 尚无任何治理提案。
 */
export type HarnessStatusValue =
  | 'draft'
  | 'pending'
  | 'approved'
  | 'canary'
  | 'active'
  | 'deprecated'
  | 'rolled_back'
  | 'none'

/** Agent 当前风险等级 */
export type AgentRiskLevel = 'low' | 'medium' | 'high'

export interface HarnessConfig {
  currentVersion?: string
  evolutionEnabled?: boolean
  evaluationWindow?: number
  evaluationWindowUnit?: string
  kpiDeviationThresholds?: { degradation?: number; breakthrough?: number }
  autoMemoryPatch?: { shortTerm?: boolean; midTerm?: boolean; longTerm?: boolean }
  proposalTriggers?: string[]
  maxAutoLevelUpgrade?: string
  requireApprovalFor?: string[]
}

export interface ExternalPluginHook {
  id: string
  name: string
  description: string
  pluginType: "email" | "crm" | "data" | "textmessage" | "customs" | "erp" | "search" | "other"
  autonomyLevel: "auto" | "suggest" | "approve"
  requiredConnector?: string
}

export interface Agent {
  id: string
  name: string
  role: string
  description: string
  status: AgentStatus
  source: AgentSource
  category: string[]
  bindSkills: string[]
  bindConnectors: string[]
  memoryPermission: 'read' | 'read-write' | 'none'
  harnessVersion: string
  /** 自动化授权等级（AGENTS.md §4.7）：L1 全自动 / L2 建议执行 / L3 需确认 / L4 禁止自动 */
  automationLevel: AutomationLevel
  canDo: string[]
  cannotDo: string[]
  /** AI 生成的 Harness Spec Markdown 文档（AGENTS.md P6 Spec-First） */
  harnessSpec?: string
  industryId?: string
  templateId?: string
  /** 标准编队主/子层级：子 Agent 指向所属主 Agent ID；主 Agent / 无层级为空 */
  parentAgentId?: string | null
  stats: {
    todayTasks: number
    successRate: number
    avgDuration: string
  }
  lastActive: string
  createdAt: string

  // ======================== 治理状态字段（v3.5 新增）========================
  /** 当前治理状态：从最新 HarnessProposal.status 派生 */
  harnessStatus?: HarnessStatusValue
  /** 风险等级：从 proposal.severity 派生或 automationLevel 映射 */
  riskLevel?: AgentRiskLevel
  /** 活跃 Canary ID（如有灰度进行中） */
  activeCanaryId?: string | null
  /** 最近一次 Proposal ID（HEP-{timestamp}） */
  latestProposalId?: string | null
  /** 最近一次 Proposal 状态 */
  latestProposalStatus?: string | null

  // ======================== C.11.2 前端证据映射字段 ========================
  /** 策略快照版本（AGENTS.md §3.3 / §6.2 审计可追溯） */
  policySnapshotVersion?: string | null
  /** 审计追踪 ID（顶层 traceId，跨实体关联） */
  auditTraceId?: string | null
  /** 运行时租约状态 */
  leaseStatus?: "active" | "expired" | "revoked" | "none"
  /** Runtime 实例健康度 */
  runtimeHealth?: "healthy" | "degraded" | "down" | "unknown"
  /** Phase1 精品化（2026-08-26）：外挂插件能力声明（可空数组） */
  externalPluginHooks?: ExternalPluginHook[]
  /** Phase2（2026-08-26）：运行时 Harness 配置（整段快照，可空） */
  harnessConfig?: HarnessConfig
}
