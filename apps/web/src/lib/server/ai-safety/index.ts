/**
 * AI 安全机制公共 API
 *
 * 导出 tryAiSafetyAutoApprove 钩子，注入到 ApprovalDeps 后，
 * createApprovalCheckpoint 会在创建 pending 记录前先尝试 AI 自动审批。
 *
 * 安全保障：
 * - L4 / critical / 不可逆动作绝对禁止 AI 自动审批（auto-approve-policy 硬门禁）
 * - 所有 AI 自动审批记录审计日志（actor='ai-safety'）
 * - 人类始终保留 override 能力
 */
export { assessRisk, type RiskAssessmentInput, type RiskAssessmentResult } from "./risk-assessor";
export {
  canAutoApprove,
  AI_AUTO_APPROVABLE_REASONS,
  AI_NEVER_APPROVABLE_REASONS,
} from "./auto-approve-policy";

import { assessRisk } from "./risk-assessor";
import type { ApprovalTriggerReason, RiskLevel } from "@orrix/agent-os/event-contracts";

/** AI 安全自动审批钩子的输入 */
export interface AiSafetyAutoApproveInput {
  triggerReason: ApprovalTriggerReason;
  riskLevel: RiskLevel;
  automationLevel: string;
  actionSummary: string;
  workspaceId: string;
}

/** AI 安全自动审批钩子的输出 */
export interface AiSafetyAutoApproveResult {
  verdict: "auto-approved" | "escalate";
  reason: string;
  assessedAt: string;
  assessor: string;
}

/**
 * AI 安全自动审批钩子
 *
 * 注入到 ApprovalDeps.tryAiSafetyAutoApprove 后，
 * createApprovalCheckpoint 会在创建 pending 记录前调用此函数。
 *
 * - verdict='auto-approved'：直接写入 'auto-approved' 状态，跳过 pending
 * - verdict='escalate'：写入 'pending' 状态，等人类审批
 */
export async function tryAiSafetyAutoApprove(
  input: AiSafetyAutoApproveInput,
): Promise<AiSafetyAutoApproveResult> {
  return assessRisk(input);
}
