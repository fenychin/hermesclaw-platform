/**
 * 连接器（Connector / MCP）领域类型
 * —— 对应 PRD 10.6.5 连接器 MCP，统一管理外部工具与数据源接入
 *
 * 三域归属：OpenClaw Execution Runtime（连接器健康状态 / ActionReceipt / ConnectorLease）
 */

import type { AutomationLevel } from "@orrix/agent-os/event-contracts"

export type ConnectorStatus = 'connected' | 'available' | 'error' | 'connecting'
export type ConnectorCategory = 'email' | 'im' | 'crm' | 'erp' | 'document' | 'data' | 'api'

/** 连接器来源 */
export type ConnectorSource = 'builtin' | 'industry-pack' | 'custom'

/** 连接器健康状态（四态） */
export type ConnectorHealth = 'active' | 'degraded' | 'disabled' | 'error'

/** ConnectorLease 租用状态 */
export type LeaseStatus = 'active' | 'pending_approval' | 'expired' | 'revoked' | 'none'

/** ConnectorLease — 连接器使用租约（Hermes 授予 Runtime 在限定窗口内使用某连接器） */
export interface ConnectorLease {
  leaseId: string
  connectorId: string
  workspaceId: string
  taskId?: string
  runtimeId: string
  grantedAt: string
  expiresAt: string
  /** 允许的操作作用域，如 ["read", "send", "write"] */
  scope: string[]
  /** 租约允许的最高风险等级 */
  maxRiskLevel: 'low' | 'medium' | 'high' | 'critical'
  /** 租约状态 */
  status: LeaseStatus
  /** 契约版本 */
  version: string
  // M11.1 发现#3：治理字段（v0.2 契约）
  /** 端到端 traceId（与 AuditLog.traceId 联动） */
  traceId?: string
  /** 关联 ApprovalCheckpoint.checkpointId（高风险场景使用） */
  approvalSnapshotId?: string
  /** 策略快照版本 */
  policySnapshotVersion?: string
}

export type { AutomationLevel }

export interface Connector {
  id: string
  name: string
  iconEmoji: string
  description: string
  status: ConnectorStatus
  category: ConnectorCategory
  /** 连接器来源：系统内置 / 行业包安装 / 用户自建 */
  source: ConnectorSource
  lastSync?: string
  permissions: string[]
  usedByAgents: string[]
  failureCount?: number
  authScope?: 'readonly' | 'readwrite'
  configStatus?: 'connected' | 'error' | 'pending_config'
  packId?: string
  version?: string
  health?: ConnectorHealth
  /** 成功率（0-100），从 ActionReceipt 表实时计算 */
  successRate?: number
  /** 失败率（0-100），从 ActionReceipt 表实时计算 */
  failureRate?: number
  /** 最近一次 ActionReceipt 时间 */
  lastReceiptAt?: string
  /** 调用此连接器所需的最低自动化等级 */
  requiredAutomationLevel?: AutomationLevel
  /** 执行器类型（config.registryType 透传，如 zoho-crm/zoho-mail/email； brain API 返回） */
  registryType?: string | null
  /** 租用状态 */
  leaseStatus?: LeaseStatus
  /** 最后心跳时间 */
  lastHeartbeatAt?: string
  /** 总调用次数（所有时间） */
  totalCalls?: number
  /**
   * 认证类型（由 config.authType 或启发式推断填充）
   * ConnectorCard 安全状态层徽章所需字段
   */
  authType?: 'none' | 'apikey' | 'oauth2' | 'basic' | 'webhook-secret'
  /**
   * 风险等级（由 config.riskLevel 或 requiredAutomationLevel 推断填充）
   * ConnectorCard 安全状态层徽章所需字段
   */
  riskLevel?: 'low' | 'medium' | 'high'
  /**
   * 是否需要管理员审批（L3/L4 级别连接器）
   * ConnectorCard 审批门禁指示器所需字段
   */
  requiresApproval?: boolean

  // ======================== C.11.2 前端证据映射字段 ========================
  /** 审计追踪 ID（顶层 traceId，跨实体关联） */
  auditTraceId?: string | null
  /** 策略快照版本（AGENTS.md §3.3 / §6.2 审计可追溯） */
  policySnapshotVersion?: string | null

  // ======================== R-01 修复（2026-07-19）：§8.2 边界 ========================
  // Drawer.Bindings Tab 数据源：富化时由 /api/brain/connectors 一并返回
  //   旧实现调用 /api/agents 绕过脑页面专用 API 管道（违反 §8.2）
  //   新实现：富化端批量查询 Agent 表，按 usedByAgents JSON 反查，注入到 linkedAgents
  /** 关联智能体列表（富化时由脑页面 API 一并返回，避免前端跨域调用 /api/agents） */
  linkedAgents?: Array<{ id: string; name: string; role: string }>
}

/** 连接器测试结果 */
export interface ConnectorTestResult {
  success: boolean
  latencyMs: number
  timestamp: string
  error?: string
  details?: Record<string, unknown>
}

/** 连接器用量快照 */
export interface ConnectorUsage {
  connectorId: string
  totalCalls24h: number
  successRate24h: number
  avgLatencyMs24h: number
  lastTestResult?: ConnectorTestResult
  lastError?: { timestamp: string; message: string }
  lastSuccessAt?: string
  recentEvents: ConnectorEvent[]
}

export interface ConnectorEvent {
  id: string
  action: string
  status: 'success' | 'failed' | 'pending'
  timestamp: string
  detail: string
  latencyMs?: number
}

/** 连接器自检项（skip = 该连接器不适用此项检查，不计失败，如 SMTP 无 HTTP ping） */
export interface ConnectorSelfCheck {
  label: string
  key: string
  status: 'pending' | 'running' | 'pass' | 'fail' | 'skip'
  detail?: string
}

/** ActionReceipt — 执行证据（OpenClaw 回执） */
export interface ActionReceipt {
  receiptId: string
  receiptHash?: string
  taskId: string
  workflowRunId: string
  connectorId: string
  idempotencyKey: string
  outcome: 'success' | 'failure'
  executedAt: string
  response?: Record<string, unknown>
  errorCode?: string
  failureReason?: string
  retryable: boolean
  durationMs?: number
  compensationStrategy?: string
  version: string
  createdAt: string
}
