"use client";

/**
 * ConversationProjectionRenderer —— 对话投影渲染器（唯一入口）
 *
 * PR-1B：将对话消息的用户可见输出完全切换为：
 *   Message metadata + ConversationProjection API + typed blocks renderer
 *
 * 不再以 Message.content 作为 UI 判断"执行成功、等待审批、失败原因"的依据。
 * content 可在过渡期保留为 answer block 的来源或 fallback，但不是真相源。
 *
 * 映射规则（固定）：
 * - answer → Streamdown（只读 markdown，禁止读 workflow JSON/reasoning/tool payload）
 * - code → CodeArtifactBlock（不拼回 Markdown fence）
 * - execution_summary → ExecutionEvidenceCard（不将 summaryId 当可读文本渲染）
 * - redacted_notice → SecurityNotice/ApprovalNotice（不展示原始敏感字段）
 *
 * 降级路径：
 * - Projection API 失败 → 仅展示已验证的 content + "执行详情暂不可用"提示
 * - 未知 block.kind → UnsupportedBlockNotice（写审计，不渲染原始 payload）
 * - summary 引用不存在 → "执行摘要尚未可用"（不显示"执行成功"）
 * - message 无 taskId/workflowRunId → 正常渲染 answer，不渲染 execution card
 * - 流式输出 → 直接用 content + MarkdownRenderer（projection 不适用于流式）
 */
import { memo, useEffect, useMemo } from "react";
import {
  ShieldAlert,
  FileCheck2,
  Code2,
  AlertTriangle,
  Info,
  Zap,
  Users,
  ClipboardCheck,
  Gavel,
  ScrollText,
  Undo2,
  FileText,
} from "lucide-react";
import { useArtifactPreviewGrant } from "@/hooks/use-artifact-preview-grant";
import type {
  ConversationBlock,
  ConversationProjection,
  ProjectionMeta,
  SkillActivityBlock as SkillActivityBlockType,
  AgentActivityBlock as AgentActivityBlockType,
  EvaluationSummaryBlock as EvaluationSummaryBlockType,
  ProposalActivityBlock as ProposalActivityBlockType,
  ApprovalActivityBlock as ApprovalActivityBlockType,
  RollbackActivityBlock as RollbackActivityBlockType,
  ArtifactBlock as ArtifactBlockType,
} from "@orrix/agent-os/event-contracts";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { stripMatchedResearchMarkers } from "@/lib/strip-research-markers";
import { useConversationProjection } from "@/hooks/use-conversation-projection";
import { ArtifactPreview } from "./artifact-preview";

// ============================================================
// 审计日志点（客户端采样记录，不记录正文内容）
// ============================================================

interface AuditLogPayload {
  action:
    | "conversation.projection.fallback_used"
    | "conversation.projection.invalid_block";
  messageId: string;
  blockKind?: string;
  reason: string;
  traceId?: string;
}

/** 客户端审计日志（批量/采样，不记录正文） */
function logProjectionAudit(payload: AuditLogPayload) {
  if (process.env.NODE_ENV !== "production") {
    // 开发环境：console.warn 便于调试
    console.warn("[projection-audit]", payload);
  }
  // 生产环境：可接入批量上报通道（当前仅 console，不记录正文）
}

// ============================================================
// ProjectionMetaBar —— UI 元信息条
// ============================================================

function ProjectionMetaBar({ meta }: { meta?: ProjectionMeta }) {
  if (!meta) return null;

  const items: { label: string; value: string; color?: string }[] = [];

  if (meta.automationLevel) {
    items.push({ label: "自动化", value: meta.automationLevel });
  }
  if (meta.riskLevel) {
    const riskColor = {
      low: "text-emerald-400",
      medium: "text-amber-400",
      high: "text-orange-400",
      critical: "text-red-400",
    }[meta.riskLevel];
    items.push({ label: "风险", value: meta.riskLevel, color: riskColor });
  }
  if (meta.approvalStatus) {
    const approvalLabel = {
      not_required: "无需审批",
      pending: "审批中",
      approved: "已批准",
      rejected: "已拒绝",
      expired: "已过期",
    }[meta.approvalStatus];
    items.push({ label: "审批", value: approvalLabel });
  }
  if (meta.receiptCompleteness) {
    const receiptLabel = {
      none: "无回执",
      partial: "部分回执",
      complete: "回执完整",
    }[meta.receiptCompleteness];
    items.push({ label: "回执", value: receiptLabel });
  }

  if (items.length === 0) return null;

  return (
    <div
      data-testid="projection-meta-bar"
      className="flex flex-wrap items-center gap-2 mb-2 text-[11px] text-muted-foreground"
    >
      {items.map((item, i) => (
        <span key={i} className="flex items-center gap-0.5">
          <span className="opacity-60">{item.label}:</span>
          <span className={item.color || "text-foreground/80"}>{item.value}</span>
        </span>
      ))}
      {meta.auditTraceId && (
        <span
          className="font-mono text-[10px] opacity-50 cursor-help"
          title="审计追溯 ID（可复制用于审计详情页查询）"
        >
          {meta.auditTraceId.slice(0, 16)}…
        </span>
      )}
    </div>
  );
}

// ============================================================
// 4 类 block 专用渲染器（严格隔离）
// ============================================================

/** answer block → Streamdown 渲染（只读 markdown） */
function AnswerBlockRenderer({ markdown }: { markdown: string }) {
  // 严格规则：Streamdown 只接收 answer.markdown
  // 禁止读取 workflow JSON、reasoning、tool payload
  // G6 修复：剥离已成功渲染为卡片的研究报告 marker，避免「卡片 + 裸 JSON」重复渲染
  const cleaned = useMemo(() => stripMatchedResearchMarkers(markdown), [markdown]);
  return <MarkdownRenderer content={cleaned} />;
}

/** code block → 独立代码块卡片（不拼回 Markdown 正文，但复用 Streamdown 高亮/复制/下载） */
function CodeArtifactBlock({ code, language }: { code: string; language?: string }) {
  // G5 修复：projection code block 此前仅 <pre><code>，无高亮/复制/下载，
  // 与 Markdown 内代码块体验不一致。现复用 MarkdownRenderer（Streamdown + Shiki
  // + copy/download 控件），保持与 answer 内嵌代码块同一渲染质量。
  // 动态 fence：必须长于 code 中任意反引号串，避免代码内含 ``` 时提前闭合。
  const fenced = useMemo(() => {
    const runs = code.match(/`+/g) ?? [];
    const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
    const fence = "`".repeat(Math.max(3, maxRun + 1));
    return `${fence}${language ?? ""}\n${code}\n${fence}`;
  }, [code, language]);

  return (
    <div
      data-testid="code-artifact-block"
      className="my-2 rounded-lg border border-border/40 bg-muted/20 overflow-hidden"
    >
      <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border/30 bg-muted/30">
        <Code2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] text-muted-foreground font-mono">
          {language || "code"}
        </span>
      </div>
      <div className="px-3 py-1 [&_pre]:my-0 [&_pre]:rounded-none [&_pre]:border-0">
        <MarkdownRenderer content={fenced} />
      </div>
    </div>
  );
}

/** execution_summary block → 执行证据卡片（不将 summaryId 当可读文本渲染） */
function ExecutionEvidenceCard({
  summaryId,
  meta,
}: {
  summaryId: string;
  meta?: ProjectionMeta;
}) {
  // 严格规则：summaryId 是引用 ID，不是给用户阅读的文本
  // 只展示"执行摘要可用"状态 + 事件流状态，不展示 summaryId 原文
  const streamStatus = meta?.eventStreamStatus;
  const receiptCompleteness = meta?.receiptCompleteness;

  return (
    <div
      data-testid="execution-evidence-card"
      className="my-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-emerald-400">
        <FileCheck2 className="size-4" aria-hidden="true" />
        <span className="font-medium">执行摘要</span>
        {streamStatus && (
          <span className="text-[11px] text-muted-foreground ml-1">
            ({streamStatus})
          </span>
        )}
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>执行详情可通过审计追溯查询</div>
        {receiptCompleteness && (
          <div>
            回执完整性:{" "}
            <span className="text-foreground/80">{receiptCompleteness}</span>
          </div>
        )}
      </div>
      {/* summaryId 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={summaryId} hidden />
    </div>
  );
}

/** skill_activity block → 技能调用活动卡片（PR-2） */
const SKILL_STATUS_CONFIG: Record<
  SkillActivityBlockType["status"],
  { label: string; color: string; icon: string }
> = {
  queued: { label: "已排队", color: "text-slate-400", icon: "⏳" },
  running: { label: "执行中", color: "text-blue-400", icon: "⚡" },
  completed: { label: "已完成", color: "text-emerald-400", icon: "✓" },
  failed: { label: "执行失败", color: "text-red-400", icon: "✕" },
  blocked: { label: "已阻断", color: "text-amber-400", icon: "⊘" },
  degraded: { label: "降级执行", color: "text-amber-400", icon: "⚠" },
};

const RECEIPT_COMPLETENESS_LABELS: Record<string, string> = {
  none: "无回执",
  partial: "部分回执",
  complete: "回执完整",
};

function SkillActivityCard({ block }: { block: SkillActivityBlockType }) {
  const statusConfig = SKILL_STATUS_CONFIG[block.status] ?? SKILL_STATUS_CONFIG.queued;
  const receiptLabel =
    RECEIPT_COMPLETENESS_LABELS[block.evidence.receiptCompleteness] ??
    block.evidence.receiptCompleteness;

  return (
    <div
      data-testid="skill-activity-card"
      className="my-2 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-blue-400">
        <Zap className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className={`text-[11px] ml-1 ${statusConfig.color}`}>
          {statusConfig.icon} {statusConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>
          事件记录: <span className="text-foreground/80">{block.evidence.eventCount}</span> 条
        </div>
        <div>
          回执状态: <span className="text-foreground/80">{receiptLabel}</span>
        </div>
        {block.durationMs != null && (
          <div>
            耗时: <span className="text-foreground/80">{block.durationMs}ms</span>
          </div>
        )}
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.invocationId} hidden />
      <data value={block.skillId} hidden />
      <data value={block.auditTraceId} hidden />
      {block.evidence.executionSummaryId && (
        <data value={block.evidence.executionSummaryId} hidden />
      )}
    </div>
  );
}

/** agent_activity block → 多 Agent 协作活动卡片（PR-3） */
const AGENT_STATUS_CONFIG: Record<
  AgentActivityBlockType["status"],
  { label: string; color: string; icon: string }
> = {
  queued: { label: "已排队", color: "text-slate-400", icon: "⏳" },
  running: { label: "执行中", color: "text-blue-400", icon: "⚡" },
  completed: { label: "已完成", color: "text-emerald-400", icon: "✓" },
  failed: { label: "执行失败", color: "text-red-400", icon: "✕" },
  blocked: { label: "已阻断", color: "text-amber-400", icon: "⊘" },
  degraded: { label: "降级执行", color: "text-amber-400", icon: "⚠" },
};

const HANDOFF_MODE_LABELS: Record<string, string> = {
  sequential: "串行协作",
  parallel: "并行协作",
  conditional: "条件分支",
};

const EVAL_STATUS_LABELS: Record<string, string> = {
  pending: "评估中",
  passed: "评估通过",
  failed: "评估未通过",
};

function AgentActivityCard({ block }: { block: AgentActivityBlockType }) {
  const statusConfig = AGENT_STATUS_CONFIG[block.status] ?? AGENT_STATUS_CONFIG.queued;
  const handoffLabel = HANDOFF_MODE_LABELS[block.handoffMode] ?? block.handoffMode;
  const receiptLabel =
    RECEIPT_COMPLETENESS_LABELS[block.evidence.receiptCompleteness] ??
    block.evidence.receiptCompleteness;

  return (
    <div
      data-testid="agent-activity-card"
      className="my-2 rounded-lg border border-purple-500/20 bg-purple-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-purple-400">
        <Users className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className="text-[11px] text-muted-foreground">{block.role}</span>
        <span className={`text-[11px] ml-1 ${statusConfig.color}`}>
          {statusConfig.icon} {statusConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>
          协作模式: <span className="text-foreground/80">{handoffLabel}</span>
        </div>
        <div>
          步骤进度:{" "}
          <span className="text-foreground/80">
            {block.evidence.completedStepCount}/{block.evidence.totalStepCount}
          </span>
        </div>
        <div>
          回执状态: <span className="text-foreground/80">{receiptLabel}</span>
        </div>
        {block.evidence.evaluationStatus && (
          <div>
            评估:{" "}
            <span className="text-foreground/80">
              {EVAL_STATUS_LABELS[block.evidence.evaluationStatus] ?? block.evidence.evaluationStatus}
            </span>
          </div>
        )}
        {block.durationMs != null && (
          <div>
            耗时: <span className="text-foreground/80">{block.durationMs}ms</span>
          </div>
        )}
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.orchestrationSessionId} hidden />
      <data value={block.subAgentTaskId} hidden />
      <data value={block.agentId} hidden />
      <data value={block.auditTraceId} hidden />
    </div>
  );
}

// ============================================================
// PR-3B: evaluation_summary block → EvaluationSummaryCard
// ============================================================

const EVAL_SUMMARY_STATUS_CONFIG: Record<
  EvaluationSummaryBlockType["status"],
  { label: string; color: string; icon: string }
> = {
  pending: { label: "评估中", color: "text-slate-400", icon: "⏳" },
  passed: { label: "评估通过", color: "text-emerald-400", icon: "✓" },
  failed: { label: "评估失败", color: "text-red-400", icon: "✕" },
  needs_review: { label: "需人工复核", color: "text-amber-400", icon: "⚠" },
  unavailable: { label: "评估不可用", color: "text-slate-500", icon: "—" },
};

const RECOMMENDED_ACTION_LABELS: Record<
  EvaluationSummaryBlockType["recommendedAction"],
  { label: string; color: string }
> = {
  none: { label: "无需额外动作", color: "text-emerald-400" },
  review: { label: "需人工复核", color: "text-amber-400" },
  propose: { label: "需提出修正提案", color: "text-orange-400" },
  approve: { label: "需审批（高风险）", color: "text-red-400" },
  rollback: { label: "建议回滚", color: "text-red-400" },
};

const EVIDENCE_COMPLETENESS_LABELS: Record<string, string> = {
  none: "无证据",
  partial: "证据不完整",
  complete: "证据完整",
};

function EvaluationSummaryCard({ block }: { block: EvaluationSummaryBlockType }) {
  const statusConfig =
    EVAL_SUMMARY_STATUS_CONFIG[block.status] ?? EVAL_SUMMARY_STATUS_CONFIG.pending;
  const actionConfig =
    RECOMMENDED_ACTION_LABELS[block.recommendedAction] ??
    { label: block.recommendedAction, color: "text-muted-foreground" };
  const evidenceLabel =
    EVIDENCE_COMPLETENESS_LABELS[block.evidenceCompleteness] ??
    block.evidenceCompleteness;

  return (
    <div
      data-testid="evaluation-summary-card"
      className="my-2 rounded-lg border border-teal-500/20 bg-teal-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-teal-400">
        <ClipboardCheck className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className={`text-[11px] ml-1 ${statusConfig.color}`}>
          {statusConfig.icon} {statusConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        {block.score && (
          <div>
            评分:{" "}
            <span className="text-foreground/80">
              {block.score.value}/{block.score.max}
            </span>
          </div>
        )}
        <div>
          规则统计:{" "}
          <span className="text-foreground/80">
            评估 {block.rules.evaluated} · 通过 {block.rules.passed} · 失败{" "}
            {block.rules.failed}
          </span>
        </div>
        <div>
          证据完整性: <span className="text-foreground/80">{evidenceLabel}</span>
        </div>
        <div>
          建议动作:{" "}
          <span className={`font-medium ${actionConfig.color}`}>
            {actionConfig.label}
          </span>
        </div>
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.evaluationReportId} hidden />
      <data value={block.auditTraceId} hidden />
    </div>
  );
}

// ============================================================
// PR-3C: governance_activity 系列 —— 治理动作投影
// ============================================================

const PROPOSAL_STATUS_CONFIG: Record<
  ProposalActivityBlockType["status"],
  { label: string; color: string; icon: string }
> = {
  pending: { label: "等待审批", color: "text-amber-400", icon: "⏳" },
  approved: { label: "已批准", color: "text-emerald-400", icon: "✓" },
  rejected: { label: "已拒绝", color: "text-red-400", icon: "✕" },
  expired: { label: "已过期", color: "text-slate-500", icon: "⌛" },
  rolled_back: { label: "已回滚", color: "text-orange-400", icon: "↩" },
  unavailable: { label: "提案不可用", color: "text-slate-500", icon: "—" },
};

const PROPOSAL_TYPE_LABELS: Record<ProposalActivityBlockType["proposalType"], string> = {
  skill_binding: "技能绑定",
  workflow_template: "工作流模板",
  memory_policy: "记忆策略",
  connector_policy: "连接器策略",
  eval_rule: "评估规则",
  unknown: "未知类型",
};

const PROPOSAL_ACTION_LABELS: Record<
  ProposalActivityBlockType["recommendedAction"],
  { label: string; color: string }
> = {
  none: { label: "无需额外动作", color: "text-emerald-400" },
  review: { label: "需人工复核", color: "text-amber-400" },
  approve: { label: "需审批", color: "text-red-400" },
  reject: { label: "建议拒绝", color: "text-red-400" },
  rollback: { label: "建议回滚", color: "text-red-400" },
};

function ProposalActivityCard({ block }: { block: ProposalActivityBlockType }) {
  const statusConfig =
    PROPOSAL_STATUS_CONFIG[block.status] ?? PROPOSAL_STATUS_CONFIG.unavailable;
  const typeLabel = PROPOSAL_TYPE_LABELS[block.proposalType] ?? block.proposalType;
  const actionConfig =
    PROPOSAL_ACTION_LABELS[block.recommendedAction] ??
    { label: block.recommendedAction, color: "text-muted-foreground" };

  return (
    <div
      data-testid="proposal-activity-card"
      className="my-2 rounded-lg border border-violet-500/20 bg-violet-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-violet-400">
        <Gavel className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className={`text-[11px] ml-1 ${statusConfig.color}`}>
          {statusConfig.icon} {statusConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>
          类型: <span className="text-foreground/80">{typeLabel}</span>
        </div>
        <div>
          风险:{" "}
          <span className="text-foreground/80">{block.riskLevel}</span>
          {" · "}
          自动化: <span className="text-foreground/80">{block.automationLevel}</span>
        </div>
        <div>
          影响: <span className="text-foreground/80">{block.impactSummary}</span>
        </div>
        {block.decidedAt && (
          <div>
            决策时间:{" "}
            <span className="text-foreground/80">
              {new Date(block.decidedAt).toLocaleString("zh-CN")}
            </span>
          </div>
        )}
        <div>
          建议动作:{" "}
          <span className={`font-medium ${actionConfig.color}`}>
            {actionConfig.label}
          </span>
        </div>
        {block.status === "pending" && (
          <div className="mt-1 text-[11px] text-amber-400/80">
            ⓘ 审批需通过 ORRIX Core 治理 API 执行，不能通过卡片直接操作
          </div>
        )}
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.proposalId} hidden />
      {block.approvalCheckpointId && (
        <data value={block.approvalCheckpointId} hidden />
      )}
      {block.rollbackRecordId && (
        <data value={block.rollbackRecordId} hidden />
      )}
      <data value={block.auditTraceId} hidden />
    </div>
  );
}

const APPROVAL_DECISION_CONFIG: Record<
  ApprovalActivityBlockType["decision"],
  { label: string; color: string; icon: string }
> = {
  pending: { label: "等待审批", color: "text-amber-400", icon: "⏳" },
  approved: { label: "已批准", color: "text-emerald-400", icon: "✓" },
  rejected: { label: "已拒绝", color: "text-red-400", icon: "✕" },
  expired: { label: "已过期", color: "text-slate-500", icon: "⌛" },
  auto_approved: { label: "自动批准", color: "text-emerald-400", icon: "⚡" },
  unavailable: { label: "审批不可用", color: "text-slate-500", icon: "—" },
};

const APPROVAL_REASON_CODE_LABELS: Record<string, string> = {
  REJECTED_BY_REVIEWER: "审批人拒绝",
  APPROVAL_TIMEOUT: "审批超时",
};

function ApprovalActivityCard({ block }: { block: ApprovalActivityBlockType }) {
  const decisionConfig =
    APPROVAL_DECISION_CONFIG[block.decision] ?? APPROVAL_DECISION_CONFIG.unavailable;
  const reasonLabel = block.reasonCode
    ? APPROVAL_REASON_CODE_LABELS[block.reasonCode] ?? block.reasonCode
    : null;

  return (
    <div
      data-testid="approval-activity-card"
      className="my-2 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-indigo-400">
        <ScrollText className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className={`text-[11px] ml-1 ${decisionConfig.color}`}>
          {decisionConfig.icon} {decisionConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>
          触发原因: <span className="text-foreground/80">{block.triggerReason}</span>
        </div>
        <div>
          风险:{" "}
          <span className="text-foreground/80">{block.riskLevel}</span>
          {" · "}
          自动化: <span className="text-foreground/80">{block.automationLevel}</span>
        </div>
        <div className="break-words">
          动作摘要: <span className="text-foreground/80">{block.actionSummary}</span>
        </div>
        {block.expiresAt && block.decision === "pending" && (
          <div>
            到期时间:{" "}
            <span className="text-foreground/80">
              {new Date(block.expiresAt).toLocaleString("zh-CN")}
            </span>
          </div>
        )}
        {block.decidedAt && (
          <div>
            决策时间:{" "}
            <span className="text-foreground/80">
              {new Date(block.decidedAt).toLocaleString("zh-CN")}
            </span>
          </div>
        )}
        {reasonLabel && (
          <div>
            原因:{" "}
            <span className="text-foreground/80">{reasonLabel}</span>
          </div>
        )}
        {block.decision === "pending" && (
          <div className="mt-1 text-[11px] text-amber-400/80">
            ⓘ 审批需通过 ORRIX Core 治理 API 执行，不能通过卡片直接操作
          </div>
        )}
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.checkpointId} hidden />
      <data value={block.auditTraceId} hidden />
    </div>
  );
}

const ROLLBACK_STATUS_CONFIG: Record<
  RollbackActivityBlockType["status"],
  { label: string; color: string; icon: string }
> = {
  requested: { label: "回滚请求已创建", color: "text-amber-400", icon: "📝" },
  pending_approval: { label: "等待审批", color: "text-amber-400", icon: "⏳" },
  in_progress: { label: "回滚进行中", color: "text-blue-400", icon: "🔄" },
  completed: { label: "回滚已完成", color: "text-emerald-400", icon: "✓" },
  failed: { label: "回滚失败", color: "text-red-400", icon: "✕" },
  unavailable: { label: "回滚不可用", color: "text-slate-500", icon: "—" },
};

const ROLLBACK_TYPE_LABELS: Record<RollbackActivityBlockType["rollbackType"], string> = {
  harness_snapshot: "Harness 快照回滚",
  delivery_manual: "交付手动回滚",
  unknown: "未知类型",
};

const ROLLBACK_REASON_CODE_LABELS: Record<string, string> = {
  ROLLBACK_EXECUTION_FAILED: "回滚执行失败",
};

function RollbackActivityCard({ block }: { block: RollbackActivityBlockType }) {
  const statusConfig =
    ROLLBACK_STATUS_CONFIG[block.status] ?? ROLLBACK_STATUS_CONFIG.unavailable;
  const typeLabel = ROLLBACK_TYPE_LABELS[block.rollbackType] ?? block.rollbackType;
  const reasonLabel = block.reasonCode
    ? ROLLBACK_REASON_CODE_LABELS[block.reasonCode] ?? block.reasonCode
    : null;

  return (
    <div
      data-testid="rollback-activity-card"
      className="my-2 rounded-lg border border-rose-500/20 bg-rose-500/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-rose-400">
        <Undo2 className="size-4" aria-hidden="true" />
        <span className="font-medium">{block.label}</span>
        <span className={`text-[11px] ml-1 ${statusConfig.color}`}>
          {statusConfig.icon} {statusConfig.label}
        </span>
      </div>
      <div className="mt-1.5 text-xs text-muted-foreground space-y-0.5">
        <div>
          回滚类型: <span className="text-foreground/80">{typeLabel}</span>
        </div>
        <div>
          影响摘要: <span className="text-foreground/80">{block.impactSummary}</span>
        </div>
        {block.requestedAt && (
          <div>
            请求时间:{" "}
            <span className="text-foreground/80">
              {new Date(block.requestedAt).toLocaleString("zh-CN")}
            </span>
          </div>
        )}
        {block.completedAt && (
          <div>
            完成时间:{" "}
            <span className="text-foreground/80">
              {new Date(block.completedAt).toLocaleString("zh-CN")}
            </span>
          </div>
        )}
        {reasonLabel && (
          <div>
            原因:{" "}
            <span className="text-foreground/80">{reasonLabel}</span>
          </div>
        )}
        {(block.status === "requested" || block.status === "pending_approval") && (
          <div className="mt-1 text-[11px] text-amber-400/80">
            ⓘ 回滚需通过 ORRIX Core 治理 API 由具备权限的人确认，不能一键自动执行
          </div>
        )}
      </div>
      {/* 引用 ID 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={block.rollbackId} hidden />
      {block.approvalCheckpointId && (
        <data value={block.approvalCheckpointId} hidden />
      )}
      <data value={block.auditTraceId} hidden />
    </div>
  );
}

/** redacted_notice block → 安全通知/审批通知 */
const REASON_CODE_LABELS: Record<string, { label: string; type: "approval" | "security" }> = {
  approval_required: { label: "高危动作等待审批", type: "approval" },
  internal_log_redacted: { label: "内部日志已脱敏", type: "security" },
  reasoning_hidden: { label: "内部推理已折叠", type: "security" },
  summary_pending: { label: "执行摘要尚未可用", type: "security" },
};

function RedactedNoticeCard({
  reasonCode,
  meta,
}: {
  reasonCode: string;
  meta?: ProjectionMeta;
}) {
  const config = REASON_CODE_LABELS[reasonCode];
  const label = config?.label ?? reasonCode;
  const isApproval = config?.type === "approval";

  // 严格规则：不展示原始敏感字段或原始拒绝原因
  // reasonCode 是机器可读代码，不直接展示给用户
  return (
    <div
      data-testid={isApproval ? "approval-notice-card" : "security-notice-card"}
      className={`my-2 rounded-lg border p-3 ${
        isApproval
          ? "border-amber-500/30 bg-amber-500/5"
          : "border-blue-500/20 bg-blue-500/5"
      }`}
    >
      <div
        className={`flex items-center gap-2 text-sm ${
          isApproval ? "text-amber-400" : "text-blue-400"
        }`}
      >
        <ShieldAlert className="size-4" aria-hidden="true" />
        <span className="font-medium">{label}</span>
      </div>
      {isApproval && meta?.riskLevel && (
        <div className="mt-1.5 text-xs text-muted-foreground">
          风险等级:{" "}
          <span className="text-foreground/80">{meta.riskLevel}</span>
        </div>
      )}
      {/* reasonCode 隐藏在 data 属性中，不作为可读文本展示 */}
      <data value={reasonCode} hidden />
    </div>
  );
}

/** 未知 block → UnsupportedBlockNotice（写审计，不渲染原始 payload） */
function UnsupportedBlockNotice({
  blockKind,
  messageId,
}: {
  blockKind: string;
  messageId: string;
}) {
  useEffect(() => {
    logProjectionAudit({
      action: "conversation.projection.invalid_block",
      messageId,
      blockKind,
      reason: "unknown block kind",
    });
  }, [blockKind, messageId]);

  return (
    <div
      data-testid="unsupported-block-notice"
      className="my-2 rounded-lg border border-border/40 bg-muted/20 p-3"
    >
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <AlertTriangle className="size-4" aria-hidden="true" />
        <span>此内容类型暂不支持展示</span>
      </div>
      {/* 不渲染原始 payload，只记录 blockKind 到 data 属性 */}
      <data value={blockKind} hidden />
    </div>
  );
}

/** 降级提示：Projection API 失败时显示 */
function FallbackNotice({ messageId }: { messageId: string }) {
  useEffect(() => {
    logProjectionAudit({
      action: "conversation.projection.fallback_used",
      messageId,
      reason: "projection API failed or unavailable",
    });
  }, [messageId]);

  return (
    <div
      data-testid="projection-fallback-notice"
      className="my-2 rounded-lg border border-amber-500/20 bg-amber-500/5 p-2 text-xs text-amber-400/80"
    >
      <Info className="inline size-3 mr-1" aria-hidden="true" />
      执行详情暂不可用
    </div>
  );
}

// ============================================================
// PR-4B: ArtifactCard —— 可追溯交付物卡片（纯渲染，无 fetch）
// ============================================================

/** Artifact status → UI 映射。
 *  Tailwind 类名必须静态书写（JIT 不识别字符串拼接），故把 color 改为预编译好的完整类字符串。
 */
interface ArtifactStatusMeta {
  label: string;
  icon: string;
  /** 边框类（border-<color>-500/20） */
  borderClass: string;
  /** 背景类（bg-<color>-500/5） */
  bgClass: string;
  /** 文本类（text-<color>-400） */
  textClass: string;
}

const ARTIFACT_STATUS_META: Record<ArtifactBlockType["status"], ArtifactStatusMeta> = {
  pending: { label: "生成中", icon: "⏳", borderClass: "border-sky-500/20", bgClass: "bg-sky-500/5", textClass: "text-sky-400" },
  ready: { label: "可用", icon: "✅", borderClass: "border-emerald-500/20", bgClass: "bg-emerald-500/5", textClass: "text-emerald-400" },
  failed: { label: "失败", icon: "❌", borderClass: "border-red-500/20", bgClass: "bg-red-500/5", textClass: "text-red-400" },
  expired: { label: "已过期", icon: "⌛", borderClass: "border-zinc-500/20", bgClass: "bg-zinc-500/5", textClass: "text-zinc-400" },
  quarantined: { label: "已隔离", icon: "🔒", borderClass: "border-orange-500/20", bgClass: "bg-orange-500/5", textClass: "text-orange-400" },
};

/** Approval status → 中文标签 */
const APPROVAL_STATUS_LABELS: Record<
  ArtifactBlockType["governance"]["approvalStatus"],
  string
> = {
  not_required: "无需审批",
  pending: "待审批",
  approved: "已批准",
  rejected: "已拒绝",
  expired: "审批过期",
};

/** Preview kind → 中文标签 */
const PREVIEW_KIND_LABELS: Record<
  ArtifactBlockType["preview"]["kind"],
  string
> = {
  none: "无预览",
  image: "图片预览",
  pdf: "PDF 预览",
  html_sandbox: "沙盒 HTML 预览",
  table: "表格预览",
};

/** 格式化文件大小 */
function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/**
 * PR-4B: ArtifactCard —— 可追溯交付物卡片。
 *
 * 红线（用户规范 §D + §L）：
 * - 纯渲染组件：不直接发起 fetch。预览 grant 请求通过 useArtifactPreviewGrant hook 注入，
 *   该 hook 在组件外独立维护请求状态；本组件只负责渲染。
 * - 不展示 storageRef / 公开 URL / connector token
 * - 不展示完整 sha256，只展示 sha256Prefix（前 12 位）
 * - 不渲染 raw HTML / file bytes / base64
 * - 预览/下载按钮通过 Hermes API 请求 grant，不直接访问存储
 */
function ArtifactCard({ block }: { block: ArtifactBlockType }) {
  const statusMeta = ARTIFACT_STATUS_META[block.status];

  // PR-4C: 预览状态管理由 hook 负责，ArtifactCard 仅消费状态/回调
  const {
    grantId: previewGrant,
    loading: previewLoading,
    error: previewError,
    requestPreview: handleRequestPreview,
    resetPreview: handleClosePreview,
  } = useArtifactPreviewGrant(block.artifactId);

  return (
    <div
      data-testid="artifact-card"
      className={`my-2 rounded-lg border ${statusMeta.borderClass} ${statusMeta.bgClass} p-3`}
    >
      {/* 顶部：图标 + 文件名 + 状态徽章 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileText
            className={`size-4 shrink-0 ${statusMeta.textClass}`}
            aria-hidden="true"
          />
          <span className="truncate text-sm font-medium text-foreground">
            {block.title}
          </span>
        </div>
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${statusMeta.textClass}`}
        >
          {statusMeta.icon} {statusMeta.label}
        </span>
      </div>

      {/* 文件 metadata */}
      <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
        <div className="flex justify-between">
          <span>类型</span>
          <span className="font-mono">{block.file.mediaType}</span>
        </div>
        <div className="flex justify-between">
          <span>大小</span>
          <span>{formatByteSize(block.file.byteSize)}</span>
        </div>
        <div className="flex justify-between">
          <span>SHA-256</span>
          <span className="font-mono">{block.file.sha256Prefix}…</span>
        </div>
      </div>

      {/* 来源追溯 */}
      <div className="mt-2 space-y-0.5 border-t border-border/40 pt-2 text-xs text-muted-foreground">
        <div className="flex justify-between">
          <span>任务</span>
          <data value={block.provenance.taskId} hidden />
          <span className="font-mono text-[10px]">
            {block.provenance.taskId.slice(0, 8)}…
          </span>
        </div>
        <div className="flex justify-between">
          <span>工作流</span>
          <data value={block.provenance.workflowRunId} hidden />
          <span className="font-mono text-[10px]">
            {block.provenance.workflowRunId.slice(0, 8)}…
          </span>
        </div>
        <div className="flex justify-between">
          <span>回执</span>
          <span>
            {block.provenance.receiptStatus === "complete" && "✅ 完整"}
            {block.provenance.receiptStatus === "partial" && "⚠️ 部分"}
            {block.provenance.receiptStatus === "missing" && "❌ 缺失"}
          </span>
        </div>
      </div>

      {/* 治理信息 */}
      <div className="mt-2 space-y-0.5 border-t border-border/40 pt-2 text-xs text-muted-foreground">
        <div className="flex justify-between">
          <span>自动化</span>
          <span>{block.governance.automationLevel}</span>
        </div>
        <div className="flex justify-between">
          <span>风险等级</span>
          <span>{block.governance.riskLevel}</span>
        </div>
        <div className="flex justify-between">
          <span>审批</span>
          <span>
            {APPROVAL_STATUS_LABELS[block.governance.approvalStatus]}
          </span>
        </div>
        <div className="flex justify-between">
          <span>审计</span>
          <data value={block.governance.auditTraceId} hidden />
          <span className="font-mono text-[10px]">
            {block.governance.auditTraceId
              ? `${block.governance.auditTraceId.slice(0, 8)}…`
              : "—"}
          </span>
        </div>
      </div>

      {/* 预览能力 + 操作提示 */}
      <div className="mt-2 border-t border-border/40 pt-2 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">
            预览: {PREVIEW_KIND_LABELS[block.preview.kind]}
          </span>
          {block.preview.available && (
            <span className="text-emerald-400">可预览</span>
          )}
        </div>

        {/* 操作能力（纯展示，不执行——用户需通过 Hermes API 请求 grant） */}
        <div className="mt-1 flex gap-3 text-[11px] text-muted-foreground">
          <span className={block.actions.canPreview ? "text-emerald-400" : ""}>
            {block.actions.canPreview ? "✓" : "✗"} 预览
          </span>
          <span className={block.actions.canDownload ? "text-emerald-400" : ""}>
            {block.actions.canDownload ? "✓" : "✗"} 下载
          </span>
          {block.actions.requiresApproval && (
            <span className="text-amber-400">⚠ 需审批</span>
          )}
        </div>

        {/* PR-4C: 预览按钮（可预览且无审批要求时显示） */}
        {block.actions.canPreview && !previewGrant && (
          <div className="mt-2">
            <button
              type="button"
              onClick={handleRequestPreview}
              disabled={previewLoading}
              className="rounded border border-border bg-background px-3 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50"
              data-testid="artifact-preview-button"
            >
              {previewLoading ? "请求预览中…" : "🔍 请求预览"}
            </button>
            {previewError && (
              <div className="mt-1 text-[11px] text-red-400">
                <Info className="inline size-3 mr-1" aria-hidden="true" />
                {previewError}
              </div>
            )}
          </div>
        )}

        {/* PR-4C: 预览内容（grant 签发后展示） */}
        {previewGrant && (
          <ArtifactPreview
            block={block}
            grantId={previewGrant}
            onClose={handleClosePreview}
          />
        )}

        {/* 审批提示 */}
        {block.actions.requiresApproval && (
          <div className="mt-1 text-[11px] text-amber-400/80">
            <Info className="inline size-3 mr-1" aria-hidden="true" />
            审批需通过 ORRIX Core 治理 API 执行，不能通过卡片直接操作
          </div>
        )}

        {/* 状态提示 */}
        {block.status === "failed" && (
          <div className="mt-1 text-[11px] text-red-400/80">
            <Info className="inline size-3 mr-1" aria-hidden="true" />
            产物生成失败，请通过任务详情查看受控错误码
          </div>
        )}
        {block.status === "quarantined" && (
          <div className="mt-1 text-[11px] text-orange-400/80">
            <Info className="inline size-3 mr-1" aria-hidden="true" />
            产物已隔离，预览和下载均被禁止
          </div>
        )}
        {block.status === "expired" && (
          <div className="mt-1 text-[11px] text-zinc-400/80">
            <Info className="inline size-3 mr-1" aria-hidden="true" />
            产物已过期，存储字节已删除
          </div>
        )}
        {block.status === "pending" && (
          <div className="mt-1 text-[11px] text-sky-400/80">
            <Info className="inline size-3 mr-1" aria-hidden="true" />
            产物生成中，请稍后刷新
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================
// block 分流（严格映射）
// ============================================================

function renderBlock(
  block: ConversationBlock,
  index: number,
  meta: ProjectionMeta | undefined,
  messageId: string,
): React.ReactNode {
  switch (block.kind) {
    case "answer":
      return <AnswerBlockRenderer key={index} markdown={block.markdown} />;
    case "code":
      return (
        <CodeArtifactBlock key={index} code={block.code} language={block.language} />
      );
    case "execution_summary":
      return (
        <ExecutionEvidenceCard
          key={index}
          summaryId={block.summaryId}
          meta={meta}
        />
      );
    case "redacted_notice":
      return (
        <RedactedNoticeCard
          key={index}
          reasonCode={block.reasonCode}
          meta={meta}
        />
      );
    case "skill_activity":
      return <SkillActivityCard key={index} block={block} />;
    case "agent_activity":
      return <AgentActivityCard key={index} block={block} />;
    case "evaluation_summary":
      return <EvaluationSummaryCard key={index} block={block} />;
    case "proposal_activity":
      return <ProposalActivityCard key={index} block={block} />;
    case "approval_activity":
      return <ApprovalActivityCard key={index} block={block} />;
    case "rollback_activity":
      return <RollbackActivityCard key={index} block={block} />;
    case "artifact":
      return <ArtifactCard key={block.artifactId} block={block} />;
    default:
      // 未知 block kind：UnsupportedBlockNotice（不渲染原始 payload）
      return (
        <UnsupportedBlockNotice
          key={index}
          blockKind={(block as { kind: string }).kind}
          messageId={messageId}
        />
      );
  }
}

// ============================================================
// ConversationProjectionRenderer —— 唯一入口
// ============================================================

export interface ConversationProjectionRendererProps {
  /** 对话 ID */
  conversationId: string | null;
  /** 消息 ID */
  messageId: string;
  /** 消息 content（fallback：projection 加载中/失败时使用） */
  fallbackContent: string;
  /** 是否流式输出（流式时直接用 fallbackContent，不查询 projection） */
  streaming?: boolean;
}

function ConversationProjectionRendererImpl({
  conversationId,
  messageId,
  fallbackContent,
  streaming = false,
}: ConversationProjectionRendererProps) {
  // 流式输出时：直接用 fallbackContent + MarkdownRenderer，不查询 projection
  // R3 修复：流式中 marker 尚未闭合时，stripMatchedResearchMarkers 剥离 marker 开头到末尾，
  // 防止裸 JSON 在 MarkdownRenderer 中闪烁（流式结束后由非流式调用走完整解析）
  if (streaming) {
    return <MarkdownRenderer content={stripMatchedResearchMarkers(fallbackContent, { isStreaming: true })} isStreaming={true} />;
  }

  // 非流式：查询 projection
  return (
    <ProjectionLoader
      conversationId={conversationId}
      messageId={messageId}
      fallbackContent={fallbackContent}
    />
  );
}

// ============================================================
// ProjectionLoader：封装 hook 调用 + 降级逻辑
// ============================================================

function ProjectionLoader({
  conversationId,
  messageId,
  fallbackContent,
}: {
  conversationId: string | null;
  messageId: string;
  fallbackContent: string;
}) {
  // v3.44.x-dev 修复：必须先判断"查询是否启用",再决定是否显示降级提示。
  // 历史问题：4 个 LLM 驱动的快捷工作流 (分析询盘/开发信/报价单/客户画像)
  //   走纯 LLM 流,没有持久化 conversationId/messageId,导致 useConversationProjection
  //   因 enabled=false 而返回 data=undefined、isError=false。
  //   旧逻辑 `if (isError || !projection)` 会把"未启用"误判为"失败",
  //   渲染 <FallbackNotice> 提示"执行详情暂不可用",误导用户认为内容有问题。
  //
  // 修复策略：
  //   - 未启用查询 (无 conversationId/messageId) → 静默渲染 content,不显示降级提示
  //     (这类消息本来就没有服务端 projection 元数据,提示毫无意义)
  //   - 启用了但 API 返回 404 (服务端没这条 message 的投影) → 也是"无数据"状态,
  //     静默渲染 content,不显示降级提示。典型场景: 流式消息的 messageId 是
  //     client-side Date.now() 时间戳,服务端根本没有这条 message。
  //   - 启用了但 API 真正报错 (5xx / 网络异常 / 格式错误) → 保留降级提示
  //   - 加载中 → 继续用 fallbackContent 避免空白闪烁
  const queryEnabled = !!conversationId && !!messageId
  const { data: projection, isLoading, isError, isNotFound } = useConversationProjection(
    conversationId,
    messageId,
  )

  // G6 修复：fallback 正文同样剥离已卡片化的研究报告 marker（防重复渲染）
  const safeFallback = useMemo(() => stripMatchedResearchMarkers(fallbackContent), [fallbackContent])

  // 加载中：显示 fallbackContent（避免空白闪烁）
  if (isLoading) {
    return <MarkdownRenderer content={safeFallback} />
  }

  // 未启用查询 OR 查询返回 404 (无数据)：
  // 直接渲染 content,不显示"执行详情暂不可用"误导用户
  if (!queryEnabled || isNotFound) {
    return <MarkdownRenderer content={safeFallback} />
  }

  // API 真正失败 (5xx/网络/格式错误)：
  // 降级到 content + 提示。仅在"启用了查询且非 404"时才显示
  if (isError || !projection) {
    return (
      <>
        <MarkdownRenderer content={safeFallback} />
        <FallbackNotice messageId={messageId} />
      </>
    )
  }

  // 有 projection：按 blocks 分流渲染（结构化真相源）
  return (
    <div data-testid="conversation-projection">
      <ProjectionMetaBar meta={projection.meta} />
      <div className="space-y-1">
        {projection.blocks.map((block, index) =>
          renderBlock(block, index, projection.meta, messageId),
        )}
      </div>
    </div>
  );
}

export const ConversationProjectionRenderer = memo(
  ConversationProjectionRendererImpl,
);
