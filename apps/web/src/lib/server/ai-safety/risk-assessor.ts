/**
 * AI 安全风险评估器
 *
 * 对审批请求进行风险评估，决定是否可由 AI 安全机制自动审批。
 * 评估维度：
 * 1. triggerReason 是否在可自动审批白名单中（auto-approve-policy）
 * 2. riskLevel / automationLevel 是否触达硬门禁
 * 3. actionSummary 是否包含危险关键词（额外兜底）
 *
 * 评估结果：
 * - verdict='auto-approved'：可由 AI 自动审批
 * - verdict='escalate'：需升级给人类审批
 */
import { ApprovalTriggerReason, type RiskLevel } from "@orrix/agent-os/event-contracts";
import { canAutoApprove } from "./auto-approve-policy";

export interface RiskAssessmentInput {
  triggerReason: ApprovalTriggerReason;
  riskLevel: RiskLevel;
  automationLevel: string;
  actionSummary: string;
  workspaceId: string;
}

export interface RiskAssessmentResult {
  verdict: "auto-approved" | "escalate";
  reason: string;
  assessedAt: string;
  assessor: string;
}

/** 危险关键词（actionSummary 中出现则升级给人类） */
const DANGER_KEYWORDS = [
  "删除生产",
  "销毁",
  "清空数据库",
  "drop table",
  "drop database",
  "强制下线",
  "吊销",
  "revoke",
  "跨租户",
  "cross-tenant",
  "凭据变更",
  "credential change",
];

/**
 * 评估审批请求的风险
 */
export function assessRisk(input: RiskAssessmentInput): RiskAssessmentResult {
  const assessedAt = new Date().toISOString();
  const assessor = "ai-safety-v1";

  // 1. 策略判定：triggerReason + riskLevel + automationLevel
  const policyResult = canAutoApprove({
    triggerReason: input.triggerReason,
    riskLevel: input.riskLevel,
    automationLevel: input.automationLevel,
  });

  if (!policyResult.ok) {
    return {
      verdict: "escalate",
      reason: policyResult.reason,
      assessedAt,
      assessor,
    };
  }

  // 2. 危险关键词兜底：actionSummary 中包含危险关键词时升级
  const lowerSummary = input.actionSummary.toLowerCase();
  for (const keyword of DANGER_KEYWORDS) {
    if (lowerSummary.includes(keyword.toLowerCase())) {
      return {
        verdict: "escalate",
        reason: `actionSummary 包含危险关键词 "${keyword}"，升级给人类审批`,
        assessedAt,
        assessor,
      };
    }
  }

  // 3. 通过所有检查 → 允许 AI 自动审批
  return {
    verdict: "auto-approved",
    reason: policyResult.reason,
    assessedAt,
    assessor,
  };
}
