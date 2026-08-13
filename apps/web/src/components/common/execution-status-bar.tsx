"use client";

/**
 * ExecutionStatusBar — 执行状态栏共用组件
 *
 * UIRR 结论：薄包装 EvidenceBadges（§12.2.3 不新增第 4 套并行实现）
 *
 * 提供用户指定的 6 字段统一接口：
 * - automationLevel badge（L1/L2/L3/L4）
 * - riskLevel chip（low/medium/high/critical）
 * - approvalStatus indicator（pending/approved/rejected/expired）
 * - SSE connection status dot（connecting/connected/disconnected/reconnecting）
 * - receipt completeness：已完成 ActionReceipt 数 / 总 ActionReceipt 数
 * - auditTraceId：hover 可复制
 *
 * v3.44.03-dev: 新增可展开证据入口（4 问）：
 * 1. 当前输入是什么？（taskInput + actionType）
 * 2. AI 决策是什么？（automationLevel + riskLevel + reasoningTraceId）
 * 3. 执行证据是什么？（workflowRunId 链接 + receipt 统计）
 * 4. 手动控制点在哪里？（approvalCheckpointId + guardrail 状态）
 *
 * @module common
 */

import { useState } from "react";
import {
  Copy,
  Check,
  Hash,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  MousePointerClick as InputIcon,
  Brain,
  FileCheck as EvidenceIcon,
  ShieldAlert,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  EvidenceBadges,
  type EvidenceFields,
} from "@/components/common/evidence-badges";

// ============================================================
// Props 契约
// ============================================================

/**
 * 证据入口数据（v3.44.03-dev 4 问）。
 *
 * 所有字段可选，未提供时不渲染对应区块。
 */
export interface EvidenceEntries {
  /** 问题1：当前输入 */
  taskInput?: {
    taskId?: string | null;
    actionType?: string | null;
    /** 输入摘要（字符串或对象，截断展示） */
    summary?: string | Record<string, unknown> | null;
  } | null;
  /** 问题2：AI 决策 */
  aiDecision?: {
    automationLevel?: string | null;
    riskLevel?: string | null;
    actionType?: string | null;
    /** 推理轨迹 ID（可跳转） */
    reasoningTraceId?: string | null;
  } | null;
  /** 问题3：执行证据 */
  executionEvidence?: {
    workflowRunId?: string | null;
    receiptCount?: number | null;
    totalReceipts?: number | null;
    eventCount?: number | null;
    latestReceiptId?: string | null;
  } | null;
  /** 问题4：手动控制点 */
  manualControlPoints?: {
    approvalCheckpointId?: string | null;
    approvalStatus?: string | null;
    guardrailTriggered?: boolean | null;
    humanInLoopRequired?: boolean | null;
  } | null;
}

export interface ExecutionStatusBarProps {
  /** 自动化等级（L1/L2/L3/L4） */
  automationLevel?: string | null;
  /** 风险等级（low/medium/high/critical） */
  riskLevel?: string | null;
  /** 审批状态（pending/approved/rejected/expired/pending_approval） */
  approvalStatus?: string | null;
  /** SSE 连接状态（connecting/connected/disconnected/reconnecting/idle/fallback-polling） */
  sseStatus?: string | null;
  /** 已完成 ActionReceipt 数 */
  receiptCount?: number | null;
  /** 总 ActionReceipt 数 */
  totalReceipts?: number | null;
  /** 审计追踪 ID（hover 可复制） */
  traceId?: string | null;
  /** v3.44.03-dev: 可展开证据入口数据（4 问） */
  evidenceEntries?: EvidenceEntries | null;
  /** 额外 className */
  className?: string;
}

// ============================================================
// 辅助函数
// ============================================================

/**
 * 将 receiptCount/totalReceipts 数字对转换为 receiptCompleteness 字符串。
 */
function computeReceiptCompleteness(
  receiptCount?: number | null,
  totalReceipts?: number | null,
): string | null {
  if (!totalReceipts || totalReceipts <= 0) return null;
  if (!receiptCount || receiptCount <= 0) return "missing";
  if (receiptCount >= totalReceipts) return "complete";
  return "partial";
}

/**
 * 将 approvalStatus 标准化为 EvidenceBadges 可识别的值。
 */
function normalizeApprovalStatus(status?: string | null): string | null {
  if (!status) return null;
  if (status === "pending_approval") return "pending";
  return status;
}

/** 检查 evidenceEntries 是否有任一非空区块 */
function hasEvidenceData(entries?: EvidenceEntries | null): boolean {
  if (!entries) return false;
  return !!(entries.taskInput || entries.aiDecision || entries.executionEvidence || entries.manualControlPoints);
}

// ============================================================
// TraceIdWithCopy — 带复制功能的 traceId 展示
// ============================================================

function TraceIdWithCopy({ traceId }: { traceId: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(traceId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默降级
    }
  };

  return (
    <div
      className="group inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono bg-muted/50 text-muted-foreground border border-border cursor-pointer hover:bg-accent transition-colors"
      title={`traceId: ${traceId}（点击复制）`}
      onClick={handleCopy}
    >
      <Hash className="size-2.5" />
      <span className="max-w-[120px] truncate">
        {traceId.length > 14 ? `${traceId.slice(0, 14)}…` : traceId}
      </span>
      {copied ? (
        <Check className="size-2.5 text-success" />
      ) : (
        <Copy className="size-2.5 opacity-0 group-hover:opacity-100 transition-opacity" />
      )}
    </div>
  );
}

// ============================================================
// EvidenceSection — 单个证据区块（4 问之一）
// ============================================================

interface EvidenceSectionProps {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}

function EvidenceSection({ icon, label, children }: EvidenceSectionProps) {
  return (
    <div className="rounded-md border border-border/50 bg-card/50 p-2 space-y-1">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        <span className="text-[10px] font-medium uppercase tracking-wide">{label}</span>
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

/** 证据行：标签 + 值（可选链接） */
function EvidenceRow({
  label,
  value,
  href,
  mono = false,
}: {
  label: string;
  value: string | null | undefined;
  href?: string;
  mono?: boolean;
}) {
  if (!value) return null;
  return (
    <div className="flex items-center gap-1 text-[10px]">
      <span className="text-muted-foreground/70 shrink-0">{label}:</span>
      {href ? (
        <a
          href={href}
          className={cn(
            "inline-flex items-center gap-0.5 text-brand hover:text-brand/80 transition-colors truncate",
            mono && "font-mono",
          )}
          title={value}
        >
          <span className="truncate max-w-[140px]">{value}</span>
          <ExternalLink className="size-2.5 shrink-0" />
        </a>
      ) : (
        <span className={cn("text-foreground/80 truncate", mono && "font-mono")} title={value}>
          {value}
        </span>
      )}
    </div>
  );
}

// ============================================================
// 主组件
// ============================================================

export function ExecutionStatusBar({
  automationLevel,
  riskLevel,
  approvalStatus,
  sseStatus,
  receiptCount,
  totalReceipts,
  traceId,
  evidenceEntries,
  className,
}: ExecutionStatusBarProps) {
  const [expanded, setExpanded] = useState(false);

  // 转换为 EvidenceBadges 的 EvidenceFields 接口
  const receiptCompleteness = computeReceiptCompleteness(receiptCount, totalReceipts);

  const fields: EvidenceFields = {
    automationLevel,
    riskLevel,
    approvalStatus: normalizeApprovalStatus(approvalStatus),
    eventStreamStatus: sseStatus,
    receiptCompleteness,
    auditTraceId: null, // traceId 单独渲染（带复制功能）
  };

  // receipt 数字展示
  const receiptLabel = receiptCompleteness
    ? `${receiptCount ?? 0}/${totalReceipts ?? 0}`
    : null;

  const showExpandButton = hasEvidenceData(evidenceEntries);

  return (
    <div className={cn("space-y-1", className)}>
      {/* 状态徽章行 */}
      <div className="flex flex-wrap items-center gap-2">
        {/* 复用 EvidenceBadges 渲染 5 个字段 */}
        <EvidenceBadges fields={fields} />

        {/* receipt 数字展示 */}
        {receiptLabel && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">回执:</span>
            <span className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium bg-muted/50 text-foreground border border-border">
              {receiptLabel}
            </span>
          </div>
        )}

        {/* traceId 带复制功能 */}
        {traceId && <TraceIdWithCopy traceId={traceId} />}

        {/* v3.44.03-dev: 展开证据入口按钮 */}
        {showExpandButton && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground hover:bg-accent transition-colors border border-border/50"
            title={expanded ? "收起证据详情" : "展开证据详情（4 问）"}
          >
            {expanded ? (
              <ChevronDown className="size-2.5" />
            ) : (
              <ChevronRight className="size-2.5" />
            )}
            证据
          </button>
        )}
      </div>

      {/* v3.44.03-dev: 可展开证据入口（4 问） */}
      {expanded && evidenceEntries && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
          {/* 问题1：当前输入是什么？ */}
          {evidenceEntries.taskInput && (
            <EvidenceSection
              icon={<InputIcon className="size-3" />}
              label="当前输入"
            >
              <EvidenceRow
                label="taskId"
                value={evidenceEntries.taskInput.taskId}
                mono
              />
              <EvidenceRow
                label="action"
                value={evidenceEntries.taskInput.actionType}
              />
              {evidenceEntries.taskInput.summary && (
                <div className="text-[10px] text-muted-foreground/70 mt-0.5">
                  {typeof evidenceEntries.taskInput.summary === "string"
                    ? evidenceEntries.taskInput.summary.length > 80
                      ? `${evidenceEntries.taskInput.summary.slice(0, 80)}…`
                      : evidenceEntries.taskInput.summary
                    : JSON.stringify(evidenceEntries.taskInput.summary).slice(0, 80) + "…"}
                </div>
              )}
            </EvidenceSection>
          )}

          {/* 问题2：AI 决策是什么？ */}
          {evidenceEntries.aiDecision && (
            <EvidenceSection
              icon={<Brain className="size-3" />}
              label="AI 决策"
            >
              <EvidenceRow
                label="等级"
                value={evidenceEntries.aiDecision.automationLevel}
              />
              <EvidenceRow
                label="风险"
                value={evidenceEntries.aiDecision.riskLevel}
              />
              <EvidenceRow
                label="trace"
                value={evidenceEntries.aiDecision.reasoningTraceId}
                href={
                  evidenceEntries.aiDecision.reasoningTraceId
                    ? `/workspace/reasoning/${evidenceEntries.aiDecision.reasoningTraceId}`
                    : undefined
                }
                mono
              />
            </EvidenceSection>
          )}

          {/* 问题3：执行证据是什么？ */}
          {evidenceEntries.executionEvidence && (
            <EvidenceSection
              icon={<EvidenceIcon className="size-3" />}
              label="执行证据"
            >
              <EvidenceRow
                label="runId"
                value={evidenceEntries.executionEvidence.workflowRunId}
                href={
                  evidenceEntries.executionEvidence.workflowRunId
                    ? `/workspace/workflow-runs/${evidenceEntries.executionEvidence.workflowRunId}`
                    : undefined
                }
                mono
              />
              <EvidenceRow
                label="回执"
                value={
                  evidenceEntries.executionEvidence.receiptCount != null
                    ? `${evidenceEntries.executionEvidence.receiptCount}/${evidenceEntries.executionEvidence.totalReceipts ?? 0}`
                    : null
                }
              />
              <EvidenceRow
                label="最新回执"
                value={evidenceEntries.executionEvidence.latestReceiptId}
                href={
                  evidenceEntries.executionEvidence.latestReceiptId
                    ? `/workspace/receipts/${evidenceEntries.executionEvidence.latestReceiptId}`
                    : undefined
                }
                mono
              />
            </EvidenceSection>
          )}

          {/* 问题4：手动控制点在哪里？ */}
          {evidenceEntries.manualControlPoints && (
            <EvidenceSection
              icon={<ShieldAlert className="size-3" />}
              label="手动控制点"
            >
              <EvidenceRow
                label="审批"
                value={evidenceEntries.manualControlPoints.approvalStatus}
              />
              <EvidenceRow
                label="checkpoint"
                value={evidenceEntries.manualControlPoints.approvalCheckpointId}
                href={
                  evidenceEntries.manualControlPoints.approvalCheckpointId
                    ? `/workspace/approvals/${evidenceEntries.manualControlPoints.approvalCheckpointId}`
                    : undefined
                }
                mono
              />
              {evidenceEntries.manualControlPoints.guardrailTriggered && (
                <div className="text-[10px] text-amber-600 font-medium">
                  ⚠ 护栏已触发
                </div>
              )}
              {evidenceEntries.manualControlPoints.humanInLoopRequired && (
                <div className="text-[10px] text-blue-600 font-medium">
                  ⓘ 需人工介入
                </div>
              )}
            </EvidenceSection>
          )}
        </div>
      )}
    </div>
  );
}
