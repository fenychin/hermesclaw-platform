/**
 * ExecutionProposal 共享工具函数
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 域：UI Projection — 纯函数工具，不含状态裁决。
 *
 * 严格状态文案来源：执行提案状态机契约（execution-proposal.ts）。
 * 禁止自创状态文案；禁止将 approved 显示为"已执行"、queued 显示为"已完成"。
 *
 * 禁止：在此文件内调用 connector / OpenClaw API，或生成任何执行对象。
 */
import type {
  ExecutionProposalStatus,
  ProposalApprovalStatus,
  AutomationLevel,
  RiskLevel,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 状态文案（严格映射，禁止自创）
// ============================================================

/**
 * 将 ExecutionProposalStatus 映射为用户可见的严格文案。
 *
 * 禁止：
 * - approved 显示"已执行"
 * - queued 显示"已完成"
 * - cancelled 显示"已撤销"
 * - partial 使用成功状态文案
 * - 无 summary 的 proposal 显示"执行完成"
 */
export function getProposalStatusLabel(
  status: ExecutionProposalStatus,
): string {
  switch (status) {
    case "draft":
      return "待确认的执行计划，未执行"
    case "blocked":
      return "已阻断，未执行"
    case "approval_required":
      return "等待人工审批，未执行"
    case "approved":
      return "已获批准，等待受控发起"
    case "queued":
      return "已进入执行队列"
    case "dispatching":
      return "ORRIX Core 正在提交执行请求"
    case "running":
      return "ORRIX Edge 正在执行"
    case "partial":
      return "部分完成，需查看失败与回执"
    case "completed":
      return "已完成，已附执行摘要"
    case "failed":
      return "执行失败，可能已有部分副作用"
    case "cancelled":
      return "已取消，不保证已撤销既有副作用"
    case "rollback_required":
      return "需要受控回滚"
    case "rolled_back":
      return "回滚已完成，必须有真实 summary"
    case "status_pending_confirmation":
      return "执行状态待确认"
    default:
      // 未知状态降级为"待确认"，禁止显示"已完成"
      return "执行状态待确认"
  }
}

// ============================================================
// 状态 tone 映射
// ============================================================

export type ProposalStatusTone =
  | "success"
  | "warning"
  | "danger"
  | "neutral"
  | "info"

/**
 * 将 ExecutionProposalStatus 映射为视觉语义 tone。
 *
 * - success: completed / rolled_back
 * - warning: partial / approval_required / queued / dispatching / running / status_pending_confirmation
 * - danger:  failed / blocked / rollback_required / cancelled
 * - neutral: draft / approved
 *
 * 颜色不是唯一状态表达方式，调用方必须同时渲染文本标签。
 */
export function getProposalStatusTone(
  status: ExecutionProposalStatus,
): ProposalStatusTone {
  switch (status) {
    case "completed":
    case "rolled_back":
      return "success"
    case "partial":
    case "approval_required":
    case "queued":
    case "dispatching":
    case "running":
    case "status_pending_confirmation":
      return "warning"
    case "failed":
    case "blocked":
    case "rollback_required":
    case "cancelled":
      return "danger"
    case "draft":
    case "approved":
      return "neutral"
    default:
      return "warning"
  }
}

/**
 * 判断状态是否需要 role=alert（阻断/失败类）。
 */
export function isAlertStatus(status: ExecutionProposalStatus): boolean {
  return status === "blocked" || status === "failed" || status === "rollback_required"
}

/**
 * 判断状态是否需要 aria-live=polite（运行中）。
 */
export function isLiveStatus(status: ExecutionProposalStatus): boolean {
  return (
    status === "running" ||
    status === "dispatching" ||
    status === "queued" ||
    status === "status_pending_confirmation"
  )
}

// ============================================================
// 回执完整度文案
// ============================================================

/**
 * ExecutionProposalProjection.receiptCompleteness 文案映射。
 *
 * 禁止：
 * - receiptCompleteness=none/partial 显示"回执完整"
 * - not_applicable 显示为"100% 完整"
 */
export function getReceiptCompletenessLabel(
  rc:
    | "not_applicable"
    | "none"
    | "partial"
    | "complete"
    | "pending_confirmation",
): string {
  switch (rc) {
    case "complete":
      return "回执完整"
    case "partial":
      return "回执部分完整"
    case "none":
      return "回执缺失"
    case "not_applicable":
      return "回执不适用"
    case "pending_confirmation":
      return "回执待确认"
    default:
      return "回执待确认"
  }
}

/**
 * 回执完整度对应的视觉 tone。
 */
export function getReceiptCompletenessTone(
  rc:
    | "not_applicable"
    | "none"
    | "partial"
    | "complete"
    | "pending_confirmation",
): ProposalStatusTone {
  switch (rc) {
    case "complete":
      return "success"
    case "partial":
    case "pending_confirmation":
      return "warning"
    case "none":
      return "danger"
    case "not_applicable":
      return "neutral"
    default:
      return "warning"
  }
}

// ============================================================
// 风险等级文案
// ============================================================

export function getRiskLevelLabel(risk: RiskLevel): string {
  switch (risk) {
    case "low":
      return "低风险"
    case "medium":
      return "中风险"
    case "high":
      return "高风险"
    case "critical":
      return "严重风险"
    default:
      return "未知风险"
  }
}

export function getRiskLevelTone(risk: RiskLevel): ProposalStatusTone {
  switch (risk) {
    case "critical":
    case "high":
      return "danger"
    case "medium":
      return "warning"
    case "low":
      return "success"
    default:
      return "neutral"
  }
}

// ============================================================
// 自动化等级文案
// ============================================================

export function getAutomationLevelLabel(level: AutomationLevel): string {
  switch (level) {
    case "L1":
      return "L1 · 自动执行"
    case "L2":
      return "L2 · 自动执行（含记录）"
    case "L3":
      return "L3 · 需人工审批"
    case "L4":
      return "L4 · 需人工执行"
    default:
      return level
  }
}

// ============================================================
// 审批状态文案
// ============================================================

export function getApprovalStatusLabel(
  status: ProposalApprovalStatus,
): string {
  switch (status) {
    case "not_required":
      return "无需审批"
    case "pending":
      return "等待人工审批"
    case "approved":
      return "已获批准"
    case "rejected":
      return "已拒绝"
    case "expired":
      return "审批已过期"
    case "blocked":
      return "未执行，已阻断"
    default:
      return status
  }
}

export function getApprovalStatusTone(
  status: ProposalApprovalStatus,
): ProposalStatusTone {
  switch (status) {
    case "approved":
    case "not_required":
      return "success"
    case "pending":
      return "warning"
    case "rejected":
    case "expired":
    case "blocked":
      return "danger"
    default:
      return "neutral"
  }
}

// ============================================================
// 能力类型 / 补偿策略文案
// ============================================================

export function getCapabilityTypeLabel(
  type: "skill" | "connector" | "workflow",
): string {
  switch (type) {
    case "skill":
      return "技能"
    case "connector":
      return "连接器"
    case "workflow":
      return "工作流"
    default:
      return type
  }
}

export function getCompensationStrategyLabel(
  strategy: "none" | "manual" | "automatic" | "not_applicable",
): string {
  switch (strategy) {
    case "none":
      return "无需补偿"
    case "manual":
      return "需人工补偿"
    case "automatic":
      return "可自动补偿"
    case "not_applicable":
      return "不可逆（不适用补偿）"
    default:
      return strategy
  }
}

// ============================================================
// ID 截断
// ============================================================

/**
 * 截断 ID 为 prefix…suffix 格式。
 */
export function truncateProposalId(
  id: string,
  prefixLen = 8,
  suffixLen = 4,
): string {
  if (!id || id.length <= prefixLen + suffixLen + 1) {
    return id
  }
  return `${id.slice(0, prefixLen)}…${id.slice(-suffixLen)}`
}

// ============================================================
// 事件 payload 脱敏
// ============================================================

/**
 * 需要脱敏的敏感键名（大小写不敏感匹配）。
 *
 * 用于移除 authorization / cookie / token / secret / password / apiKey / credential。
 */
const SENSITIVE_KEY_PATTERNS = [
  /authorization/i,
  /cookie/i,
  /token/i,
  /secret/i,
  /password/i,
  /api[_-]?key/i,
  /credential/i,
]

/**
 * 脱敏事件 payload —— 递归移除 authorization/cookie/token/secret/password/apiKey/credential 键。
 *
 * 禁止将原始 answer / SSE / receipt / 用户输入直接展示或打印到 console。
 * 返回的是深拷贝，不修改入参。
 */
export function sanitizeEventPayload(payload: unknown): unknown {
  if (payload === null || payload === undefined) {
    return payload
  }

  if (Array.isArray(payload)) {
    return payload.map(sanitizeEventPayload)
  }

  if (typeof payload === "object") {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERNS.some((p) => p.test(key))) {
        result[key] = "[REDACTED]"
      } else {
        result[key] = sanitizeEventPayload(value)
      }
    }
    return result
  }

  return payload
}
