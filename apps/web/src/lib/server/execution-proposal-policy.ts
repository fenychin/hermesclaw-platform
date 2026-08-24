/**
 * ExecutionProposal Policy — 风险判定 / Capability 解析 / 补偿策略
 *
 * HermesClaw V3 第 4 批。
 * 域：Hermes Runtime Contract（执行提案策略层）。
 *
 * 职责：
 * 1. 从 AnswerViewModel.executionCandidates 中按 selectedActionIds 筛选候选动作
 * 2. 解析 capability mapping（Industry Pack capabilityKey → capability type / risk / irreversibility）
 * 3. 计算 proposal 风险等级（取所有步骤最高风险）
 * 4. 判定 requiresHumanApproval（不可逆步骤必须 true）
 * 5. 判定 automationLevel（按风险等级派生：low→L1, medium→L2, high→L3, critical→L4）
 * 6. 判定补偿策略（isIrreversible → not_applicable/manual；isExternalAction → manual；其他 → none）
 *
 * 禁止：
 * - 从 Markdown 文本推断动作
 * - 模型自由填写 connectorId/URL/recipient
 * - 跳过风险判定
 */
import crypto from "crypto"
import type {
  AutomationLevel,
  RiskLevel,
  CompensationStrategy,
  ExecutionCandidate,
  ExecutionProposalStep,
} from "@orrix/agent-os/event-contracts"

// ─── 风险权重（用于风险等级比较）──────────────────────────────────────

/**
 * 风险等级权重表。
 * 用于在多个步骤间比较并取最高风险。
 */
export const RISK_WEIGHT: Record<RiskLevel, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
}

// ─── 候选动作筛选 ─────────────────────────────────────────────────────

/**
 * 从 executionCandidates 中按 selectedActionIds 筛选候选动作。
 *
 * 仅返回 actionId 精确匹配的候选；selectedActionIds 中不存在于 candidates 的项
 * 会出现在 missing 列表中，调用方必须据此 fail-closed。
 *
 * 禁止从 Markdown 文本或模型自由文本推断动作。
 */
export function selectExecutionCandidates(input: {
  candidates: ExecutionCandidate[]
  selectedActionIds: string[]
}): { selected: ExecutionCandidate[]; missing: string[] } {
  const candidateMap = new Map<string, ExecutionCandidate>()
  for (const candidate of input.candidates) {
    candidateMap.set(candidate.actionId, candidate)
  }

  const selected: ExecutionCandidate[] = []
  const missing: string[] = []
  for (const actionId of input.selectedActionIds) {
    const candidate = candidateMap.get(actionId)
    if (candidate) {
      selected.push(candidate)
    } else {
      missing.push(actionId)
    }
  }

  return { selected, missing }
}

// ─── 风险等级计算 ─────────────────────────────────────────────────────

/**
 * 计算 proposal 风险等级 —— 取所有步骤 riskLevel 的最高值。
 *
 * 步骤为空时返回 "low"（最低风险，调用方应在 schema 校验前确保至少 1 个步骤）。
 */
export function computeProposalRiskLevel(steps: ExecutionProposalStep[]): RiskLevel {
  if (steps.length === 0) {
    return "low"
  }

  let highest: RiskLevel = "low"
  let highestWeight = RISK_WEIGHT["low"]
  for (const step of steps) {
    const weight = RISK_WEIGHT[step.riskLevel]
    if (weight > highestWeight) {
      highestWeight = weight
      highest = step.riskLevel
    }
  }
  return highest
}

// ─── 人工审批判定 ─────────────────────────────────────────────────────

/**
 * 判定 proposal 是否需要人工审批。
 *
 * 规则：
 * - 任一步骤 isIrreversible=true → true（不可逆步骤必须人工审批）
 * - 任一步骤 isExternalAction=true 且 riskLevel=high/critical → true
 * - 其他 → false
 */
export function computeRequiresHumanApproval(steps: ExecutionProposalStep[]): boolean {
  for (const step of steps) {
    if (step.isIrreversible) {
      return true
    }
    if (step.isExternalAction && (step.riskLevel === "high" || step.riskLevel === "critical")) {
      return true
    }
  }
  return false
}

// ─── 自动化等级派生 ───────────────────────────────────────────────────

/**
 * 按风险等级派生自动化等级（AGENTS §5.2）。
 * - low → L1（仅建议级）
 * - medium → L2（半自动，人工触发）
 * - high → L3（自动执行低风险、高风险需审批）
 * - critical → L4（全自动，默认禁止）
 */
export function deriveAutomationLevel(riskLevel: RiskLevel): AutomationLevel {
  switch (riskLevel) {
    case "low":
      return "L1"
    case "medium":
      return "L2"
    case "high":
      return "L3"
    case "critical":
      return "L4"
  }
}

// ─── 补偿策略判定 ─────────────────────────────────────────────────────

/**
 * 判定单个步骤的补偿策略（回滚规划）。
 *
 * 规则（按优先级）：
 * - isIrreversible=true → "not_applicable"（不可逆操作，须审批阻断）
 * - isExternalAction=true → "manual"（外部副作用，需人工补偿）
 * - 其他 → "none"（只读操作，无需补偿）
 */
export function resolveCompensationStrategy(step: {
  isIrreversible: boolean
  isExternalAction: boolean
  riskLevel: RiskLevel
}): CompensationStrategy {
  if (step.isIrreversible) {
    return "not_applicable"
  }
  if (step.isExternalAction) {
    return "manual"
  }
  return "none"
}

// ─── 步骤构建 ─────────────────────────────────────────────────────────

/**
 * 从 ExecutionCandidate 构建 ExecutionProposalStep。
 *
 * - 自动生成 stepId（`step-${crypto.randomUUID()}`）
 * - 调用 resolveCompensationStrategy 填充 compensationStrategy
 * - expectedEvidenceKinds 按 capabilityType 派生：
 *   - connector → ["execution_event"]
 *   - workflow → ["workflow_summary"]
 *   - skill → ["execution_event"]（schema 要求 min(1)，不能用空数组）
 *
 * 禁止模型自由填写 connectorId/URL/recipient；这些字段不在此层注入。
 */
export function buildProposalStepFromCandidate(
  candidate: ExecutionCandidate
): ExecutionProposalStep {
  const expectedEvidenceKinds: string[] =
    candidate.capabilityType === "workflow"
      ? ["workflow_summary"]
      : ["execution_event"]

  const compensationStrategy = resolveCompensationStrategy({
    isIrreversible: candidate.isIrreversible,
    isExternalAction: candidate.isExternalAction,
    riskLevel: candidate.riskLevel,
  })

  return {
    stepId: `step-${crypto.randomUUID()}`,
    capabilityKey: candidate.capabilityKey,
    capabilityType: candidate.capabilityType,
    label: candidate.label,
    description: candidate.description,
    inputSummary: candidate.inputSummary,
    expectedEvidenceKinds,
    isExternalAction: candidate.isExternalAction,
    isIrreversible: candidate.isIrreversible,
    compensationStrategy,
    industryPackId: candidate.industryPackId,
    riskLevel: candidate.riskLevel,
  }
}

// ─── 输入摘要脱敏 ─────────────────────────────────────────────────────

/**
 * 敏感信息匹配模式（与 ExecutionProposalStepSchema.superRefine 中的基础防护对齐）。
 * 匹配 credential / password / token / cookie / api_key / secret 及其赋值。
 */
const SENSITIVE_INPUT_PATTERNS: RegExp[] = [
  /credential\s*[:=]\s*\S+/gi,
  /password\s*[:=]\s*\S+/gi,
  /token\s*[:=]\s*\S+/gi,
  /cookie\s*[:=]\s*\S+/gi,
  /api[_-]?key\s*[:=]\s*\S+/gi,
  /secret\s*[:=]\s*\S+/gi,
]

/** inputSummary 最大长度（与 ExecutionProposalStepSchema.inputSummary.max 对齐）。 */
const INPUT_SUMMARY_MAX_LENGTH = 4_000

/**
 * 脱敏输入摘要。
 *
 * - 移除 credential/token/cookie/api_key/secret 等敏感信息（替换为 [REDACTED]）
 * - 截断到 4000 字符
 * - 返回脱敏后的字符串
 *
 * 注意：此函数为防御性脱敏，调用方仍须确保上游不注入敏感信息。
 */
export function sanitizeInputSummary(input: string): string {
  let sanitized = input
  for (const pattern of SENSITIVE_INPUT_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match) => {
      // 保留键名，仅替换值
      const sepMatch = match.match(/[:=]/)
      if (sepMatch && sepMatch.index !== undefined) {
        const keyPart = match.slice(0, sepMatch.index + 1)
        return `${keyPart} [REDACTED]`
      }
      return "[REDACTED]"
    })
  }

  if (sanitized.length > INPUT_SUMMARY_MAX_LENGTH) {
    sanitized = sanitized.slice(0, INPUT_SUMMARY_MAX_LENGTH)
  }

  return sanitized
}
