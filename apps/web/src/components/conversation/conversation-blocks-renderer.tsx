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
import { memo, useEffect } from "react";
import {
  ShieldAlert,
  FileCheck2,
  Code2,
  AlertTriangle,
  Info,
  Zap,
  Users,
  ClipboardCheck,
} from "lucide-react";
import type {
  ConversationBlock,
  ConversationProjection,
  ProjectionMeta,
  SkillActivityBlock as SkillActivityBlockType,
  AgentActivityBlock as AgentActivityBlockType,
  EvaluationSummaryBlock as EvaluationSummaryBlockType,
} from "@hermesclaw/event-contracts";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { useConversationProjection } from "@/hooks/use-conversation-projection";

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
  return <MarkdownRenderer content={markdown} />;
}

/** code block → 独立代码块卡片（不拼回 Markdown fence） */
function CodeArtifactBlock({ code, language }: { code: string; language?: string }) {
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
      <pre className="p-3 text-sm leading-relaxed text-foreground/90 overflow-x-auto">
        <code>{code}</code>
      </pre>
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
  if (streaming) {
    return <MarkdownRenderer content={fallbackContent} isStreaming={true} />;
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
  const { data: projection, isLoading, isError } = useConversationProjection(
    conversationId,
    messageId,
  );

  // 加载中：显示 fallbackContent（避免空白闪烁）
  if (isLoading) {
    return <MarkdownRenderer content={fallbackContent} />;
  }

  // API 失败：降级到 content + "执行详情暂不可用"提示
  if (isError || !projection) {
    return (
      <>
        <MarkdownRenderer content={fallbackContent} />
        <FallbackNotice messageId={messageId} />
      </>
    );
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
