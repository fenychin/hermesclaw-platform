/**
 * Answer Card 共享工具函数
 *
 * HermesClaw V3 第 3 批新增。
 * 域：UI Projection — 纯函数工具，不含状态裁决。
 *
 * 禁止：在此文件内计算 governance / quality / status 裁决。
 */
import type {
  AnswerViewModel,
  EvidenceRef,
  EvidenceKind,
} from "@hermesclaw/event-contracts"
import type { AnswerStreamPhase } from "@/types/answer-ui"

// ============================================================
// ID 截断
// ============================================================

/**
 * 截断 ID 为 prefix…suffix 格式。
 * @param id 完整 ID
 * @param prefixLen 前缀长度（默认 8）
 * @param suffixLen 后缀长度（默认 4）
 * @returns 截断后的 ID，如 "trace-01…a3f5"
 */
export function truncateId(id: string, prefixLen = 8, suffixLen = 4): string {
  if (!id || id.length <= prefixLen + suffixLen + 1) {
    return id
  }
  return `${id.slice(0, prefixLen)}…${id.slice(-suffixLen)}`
}

// ============================================================
// URI 安全校验
// ============================================================

/** 允许的 URI 协议 */
const SAFE_URI_PROTOCOLS = new Set(["https:", "http:"])

/**
 * 校验 URI 是否安全可点击。
 *
 * 只允许：
 * - https:
 * - http:（可显示安全提示）
 * - 与本域匹配的相对链接（以 / 开头）
 *
 * 拒绝：
 * - javascript:
 * - data:
 * - file:
 * - 空白或无法解析 URI
 */
export function isSafeUri(uri: string | undefined): boolean {
  if (!uri || uri.trim() === "") return false

  const trimmed = uri.trim()

  // 相对链接（以 / 开头，不以 // 开头）
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return true
  }

  try {
    const parsed = new URL(trimmed)
    return SAFE_URI_PROTOCOLS.has(parsed.protocol)
  } catch {
    return false
  }
}

/**
 * 判断 URI 是否为 http（非 https），用于显示安全提示。
 */
export function isHttpUri(uri: string | undefined): boolean {
  if (!uri) return false
  try {
    const parsed = new URL(uri)
    return parsed.protocol === "http:"
  } catch {
    return false
  }
}

// ============================================================
// 状态文案映射
// ============================================================

export interface StatusDisplay {
  label: string
  /** 语义色类名（Tailwind） */
  tone: "success" | "warning" | "danger" | "neutral" | "info"
  /** 是否暗示有外部执行（永远 false — completed 不暗示已执行） */
  impliesExecution: boolean
}

/**
 * 将 AnswerViewModel.status 映射为用户可见文案和视觉语义。
 */
export function getStatusDisplay(
  status: AnswerViewModel["status"],
): StatusDisplay {
  switch (status) {
    case "completed":
      return { label: "已完成", tone: "success", impliesExecution: false }
    case "partial":
      return { label: "部分完成", tone: "warning", impliesExecution: false }
    case "blocked":
      return { label: "已阻断", tone: "danger", impliesExecution: false }
    case "failed":
      return { label: "生成失败", tone: "danger", impliesExecution: false }
    case "cancelled":
      return { label: "已取消", tone: "neutral", impliesExecution: false }
    case "streaming":
      return { label: "正在生成", tone: "info", impliesExecution: false }
    default:
      // 未知状态降级为 partial 风格，禁止显示"已完成"
      return { label: "状态待确认", tone: "warning", impliesExecution: false }
  }
}

// ============================================================
// 流式阶段文案
// ============================================================

/**
 * 将 AnswerStreamPhase 映射为用户可见文案。
 */
export function getPhaseLabel(phase: AnswerStreamPhase): string {
  switch (phase) {
    case "idle":
      return "等待开始"
    case "planning":
      return "正在进行策略与范围检查"
    case "approval_required":
      return "请求需要受控审批或工作流支持"
    case "composing":
      return "正在生成结构化回答"
    case "validating":
      return "正在校验输出格式"
    case "evaluating":
      return "正在评估回答质量"
    case "completed":
      return "已完成"
    case "partial":
      return "部分完成"
    case "failed":
      return "生成过程失败"
    case "cancelled":
      return "已取消生成"
    case "recovering":
      return "正在恢复已保存的回答状态"
    default:
      return "处理中"
  }
}

// ============================================================
// Evidence 标签映射
// ============================================================

/**
 * 将 EvidenceKind 映射为中文标签。
 */
export function getEvidenceKindLabel(kind: EvidenceKind): string {
  switch (kind) {
    case "action_receipt":
      return "动作回执"
    case "execution_event":
      return "执行事件"
    case "workflow_summary":
      return "工作流摘要"
    case "workspace_file":
      return "工作区文件"
    case "search_source":
      return "检索来源"
    case "memory":
      return "记忆引用"
    case "model_inference":
      return "模型推断"
    case "user_attachment":
      return "用户附件"
    default:
      return "未知证据"
  }
}

/**
 * 将 EvidenceRef.verification 映射为中文标签和语义色。
 */
export function getVerificationDisplay(
  verification: EvidenceRef["verification"],
): { label: string; tone: "success" | "warning" | "neutral" | "info" } {
  switch (verification) {
    case "verified":
      return { label: "已验证", tone: "success" }
    case "partial":
      return { label: "部分验证", tone: "warning" }
    case "unverified":
      return { label: "待确认", tone: "warning" }
    case "inference":
      return { label: "模型推断", tone: "info" }
    default:
      return { label: "未知", tone: "neutral" }
  }
}

// ============================================================
// 分数格式化
// ============================================================

/**
 * 将 0-1 分数格式化为 0-100% 字符串。
 * 前端只格式化，不重算。
 */
export function formatScore(score: number): string {
  return `${Math.round(score * 100)}%`
}

// ============================================================
// 证据聚合统计
// ============================================================

export interface EvidenceStats {
  verified: number
  partial: number
  unverified: number
  inference: number
  total: number
}

/**
 * 统计证据列表中各验证等级的数量。
 */
export function getEvidenceStats(evidence: EvidenceRef[]): EvidenceStats {
  const stats: EvidenceStats = {
    verified: 0,
    partial: 0,
    unverified: 0,
    inference: 0,
    total: evidence.length,
  }

  for (const e of evidence) {
    switch (e.verification) {
      case "verified":
        stats.verified++
        break
      case "partial":
        stats.partial++
        break
      case "unverified":
        stats.unverified++
        break
      case "inference":
        stats.inference++
        break
    }
  }

  return stats
}

// ============================================================
// 安全复制文本提取
// ============================================================

/**
 * 从 AnswerViewModel 提取可复制的可读文本。
 * 不复制内部 IDs、trace、governance JSON。
 */
export function extractCopyableText(answer: AnswerViewModel): string {
  const parts: string[] = []

  if (answer.title) {
    parts.push(answer.title)
    parts.push("")
  }

  if (answer.executiveSummary.length > 0) {
    parts.push("摘要")
    parts.push(...answer.executiveSummary.map((s) => `- ${s}`))
    parts.push("")
  }

  for (const section of answer.sections) {
    parts.push(`## ${section.heading}`)
    parts.push(section.bodyMarkdown)
    parts.push("")
  }

  for (const table of answer.tables) {
    if (table.title) {
      parts.push(`### ${table.title}`)
    }
    parts.push(`| ${table.columns.join(" | ")} |`)
    parts.push(`| ${table.columns.map(() => "---").join(" | ")} |`)
    for (const row of table.rows) {
      parts.push(`| ${row.join(" | ")} |`)
    }
    parts.push("")
  }

  if (answer.unverifiedClaims.length > 0) {
    parts.push("待确认项")
    parts.push(...answer.unverifiedClaims.map((c) => `- ${c}`))
  }

  return parts.join("\n").trim()
}

// ============================================================
// Governance 字段文案
// ============================================================

/**
 * 将 automationLevel 映射为用户可见文案。
 */
export function getAutomationLevelLabel(level: string): string {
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

/**
 * 将 riskLevel 映射为用户可见文案。
 */
export function getRiskLevelLabel(level: string): string {
  switch (level) {
    case "low":
      return "低风险"
    case "medium":
      return "中风险"
    case "high":
      return "高风险"
    case "critical":
      return "严重风险"
    default:
      return level
  }
}

/**
 * 将 approvalStatus 映射为用户可见文案。
 */
export function getApprovalStatusLabel(status: string): string {
  switch (status) {
    case "not_required":
      return "无需审批"
    case "pending":
      return "等待人工审批"
    case "approved":
      return "已批准"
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

/**
 * 将 eventStreamStatus 映射为用户可见文案。
 */
export function getEventStreamStatusLabel(status: string): string {
  switch (status) {
    case "not_started":
      return "未开始"
    case "streaming":
      return "进行中"
    case "completed":
      return "已完成"
    case "partial":
      return "部分完成"
    case "failed":
      return "失败"
    case "cancelled":
      return "已取消"
    default:
      return status
  }
}

/**
 * 将 receiptCompleteness 映射为用户可见文案。
 * not_applicable 不得显示为"100% 完整"。
 */
export function getReceiptCompletenessLabel(completeness: string): string {
  switch (completeness) {
    case "complete":
      return "完整"
    case "partial":
      return "部分完整"
    case "missing":
      return "缺失"
    case "not_applicable":
      return "不适用"
    default:
      return completeness
  }
}
