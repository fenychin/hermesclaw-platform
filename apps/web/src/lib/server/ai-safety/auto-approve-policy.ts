/**
 * AI 安全自动审批策略
 *
 * 定义哪些审批类型（triggerReason）可由 AI 安全机制自动审批，
 * 哪些必须保留给人类（最后一道门禁）。
 *
 * 设计原则（AGENTS.md §4.7 + 用户要求）：
 * - L4 / critical 风险 / 不可逆动作 → 绝对禁止 AI 自动审批，必须人类
 * - L3 以下 / 过渡性审批（纯配置变更、草稿评审、评估信号）→ 可由 AI 安全机制审批
 * - AI 自动审批必须记录审计日志（actor='ai-safety'）
 * - 人类始终保留 override 能力（可在审批页面拒绝 AI 自动审批的结果）
 */
import { ApprovalTriggerReason, type RiskLevel } from "@orrix/agent-os/event-contracts";

/**
 * 可由 AI 安全机制自动审批的 triggerReason
 *
 * 这些审批类型的特点：
 * - 纯内部状态变更，无外部副作用
 * - 已有补偿机制（回滚/快照）
 * - 过渡性审批（草稿态/评估信号）
 *
 * P0-1 修复（MVP 发布前审查）：移除 MANUAL_ESCALATION。
 *   MANUAL_ESCALATION 语义为"人工升级接管触发审批"，用于 Runtime 高风险操作
 *   （跨租户隔离例外、强制抢占独占租约、变更生产凭据、断路器重置、手动回滚、
 *   验证码人工接管等 9 处生产代码）。这些操作本应人类审批，被错误放入 AI 自动
 *   审批白名单会导致审批门禁形同虚设（AGENTS.md §5.2 人工审批门禁失效）。
 */
export const AI_AUTO_APPROVABLE_REASONS: ReadonlySet<ApprovalTriggerReason> = new Set([
  // 纯配置变更，可 AI 评估后回滚
  ApprovalTriggerReason.MEMORY_POLICY_CHANGE,
  // 草稿态，未激活，可 AI 评审
  ApprovalTriggerReason.SKILL_DRAFT_REVIEW,
  // 评估窗口自适应，纯指标驱动（预留）
  ApprovalTriggerReason.EVAL_WINDOW_ADAPTIVE,
  // 工作流计划，有 Canary 兜底
  ApprovalTriggerReason.PLAN_DELIVERY_PROPOSED,
  // 评估信号触发，有回滚机制
  ApprovalTriggerReason.EVAL_PROPOSAL_GENERATED,
]);

/**
 * 绝对禁止 AI 自动审批的 triggerReason（人类最终门禁）
 *
 * 这些审批类型涉及：
 * - L4 自动化等级
 * - critical 风险（跨租户隔离、生产凭据）
 * - 不可逆动作
 * - 跨人审批防线
 */
export const AI_NEVER_APPROVABLE_REASONS: ReadonlySet<ApprovalTriggerReason> = new Set([
  // L4 Skill 绑定，影响智能体能力边界
  ApprovalTriggerReason.SKILL_BINDING_L4_APPROVAL,
  // critical 风险动作
  ApprovalTriggerReason.RISK_LEVEL_CRITICAL,
  // 不可逆动作（预留）
  ApprovalTriggerReason.IRREVERSIBLE_ACTION,
  // 配置医生修复（2026-11-11 §6.5.1）：单点审批已把跨人防线换成风险确认，
  // 若再允许 AI 自动审批，等于「AI 提案 + AI 批准 + AI 执行」三重闭环，
  // 治理上不可接受。必须由真人确认风险（acknowledgedRisks）后放行。
  ApprovalTriggerReason.CONFIG_DOCTOR_REPAIR,
]);

/**
 * 判断审批请求是否可由 AI 安全机制自动审批
 *
 * 判定逻辑：
 * 1. triggerReason 在 AI_NEVER_APPROVABLE_REASONS 中 → 拒绝
 * 2. riskLevel === 'critical' → 拒绝（硬门禁）
 * 3. automationLevel === 'L4' → 拒绝（硬门禁）
 * 4. triggerReason 在 AI_AUTO_APPROVABLE_REASONS 中 → 允许
 * 5. 其他 → 拒绝（默认保守，需人类审批）
 */
export function canAutoApprove(input: {
  triggerReason: ApprovalTriggerReason;
  riskLevel: RiskLevel;
  automationLevel: string;
}): { ok: boolean; reason: string } {
  // 硬门禁 1：triggerReason 在禁止列表中
  if (AI_NEVER_APPROVABLE_REASONS.has(input.triggerReason)) {
    return {
      ok: false,
      reason: `triggerReason ${input.triggerReason} 属于人类最终门禁，禁止 AI 自动审批`,
    };
  }

  // 硬门禁 2：critical 风险等级
  if (input.riskLevel === "critical") {
    return {
      ok: false,
      reason: "critical 风险等级必须人类审批（最后一道门禁）",
    };
  }

  // 硬门禁 3：L4 自动化等级
  if (input.automationLevel === "L4") {
    return {
      ok: false,
      reason: "L4 自动化等级禁止 AI 自动审批（AGENTS.md §4.7 硬契约）",
    };
  }

  // 允许：triggerReason 在可自动审批列表中
  if (AI_AUTO_APPROVABLE_REASONS.has(input.triggerReason)) {
    return {
      ok: true,
      reason: `triggerReason ${input.triggerReason} 允许 AI 安全机制自动审批`,
    };
  }

  // 默认保守：其他类型需人类审批
  return {
    ok: false,
    reason: `triggerReason ${input.triggerReason} 不在 AI 自动审批白名单中，需人类审批`,
  };
}
