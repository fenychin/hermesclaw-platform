/**
 * 审批分级（Approval Tier Classification）
 *
 * 2026-10-17 审批流简化升级：把 ApprovalCheckpoint 分为两档——
 *   - critical-gate（重要审批）：high/critical 风险、L4、Harness 演化提案、
 *     高危 triggerReason 族（不可逆/L4 绑定/灰度激活/发布审核/能力晋升/等级升降）。
 *     永不进入批量通道，永远单条审批 + L3 二次确认。
 *   - standard（次要审批）：medium/low 配置类（绑定提案、草稿评审、策略微调等）。
 *     允许就地一键审批与批量批准（仍走同一 decide 状态机 + 审计）。
 *
 * 治理红线（对应 AGENTS.md §5.2 / §6.5）：分级只影响「交互形态」，不改变
 * 任何审批的强制性与审计链；未知/缺失字段一律 fail-closed 归入 critical-gate。
 *
 * 纯函数：服务端批量门禁（/api/approvals/batch-decide）与
 * 审批中心前端分组共用，单一事实源。
 */

import {
  ApprovalTriggerReason,
} from "@orrix/agent-os/event-contracts";

export type ApprovalTier = "critical-gate" | "standard";

/** 分级入参（Prisma 行与前端序列化契约的公共子集） */
export interface ClassifyCheckpointInput {
  riskLevel?: string | null;
  automationLevel?: string | null;
  triggerReason?: string | null;
  /** Harness 演化提案关联（decide 路由强制 ADMIN/OWNER，天然重要级） */
  proposalId?: string | null;
}

/**
 * 无论 triggerReason 如何，这些枚举族一律 critical-gate：
 * - L4 技能绑定 / 不可逆动作 / Canary 激活 / 发布审核 / 能力晋升
 * - 等级升降（automation.level.l3_l4）：治理边界变更
 * - 显式 high/critical 风险标记（防历史数据 riskLevel 字段漂移）
 */
const CRITICAL_TRIGGER_REASONS = new Set<string>([
  ApprovalTriggerReason.SKILL_BINDING_L4_APPROVAL,
  ApprovalTriggerReason.IRREVERSIBLE_ACTION,
  ApprovalTriggerReason.CANARY_ACTIVATION,
  ApprovalTriggerReason.PUBLISH_REVIEW,
  ApprovalTriggerReason.CAPABILITY_PROMOTION,
  ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
  ApprovalTriggerReason.RISK_LEVEL_HIGH,
  ApprovalTriggerReason.RISK_LEVEL_CRITICAL,
]);

export function classifyCheckpoint(input: ClassifyCheckpointInput): ApprovalTier {
  // Harness 演化提案：治理对象变更，仅 ADMIN/OWNER 可决，重要级
  if (input.proposalId) return "critical-gate";

  // 显式高危 triggerReason（优先于 riskLevel 字段，防漂移）
  if (input.triggerReason && CRITICAL_TRIGGER_REASONS.has(input.triggerReason)) {
    return "critical-gate";
  }

  // L4 自动化等级：绝不入批量
  if (input.automationLevel === "L4") return "critical-gate";

  // 风险等级：high/critical 重要级；未知值 fail-closed 归重要
  const risk = (input.riskLevel ?? "").toLowerCase();
  if (risk === "high" || risk === "critical") return "critical-gate";
  if (risk !== "low" && risk !== "medium") return "critical-gate";

  return "standard";
}

/** 便捷判定：是否允许进入批量决策通道（仅 standard 级 pending） */
export function isBatchEligible(input: ClassifyCheckpointInput & { decision?: string | null }): boolean {
  return classifyCheckpoint(input) === "standard" && input.decision === "pending";
}
