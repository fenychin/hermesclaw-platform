"use client";

/**
 * DeliveryCard — Phase 4 聊天交付卡片
 *
 * 契约（§1）：所有字段来自 GET /api/workflow-runs/[id]/status 真实响应，禁止假数据。
 * 契约（§3）：操作全部走 Hermes API，禁止前端直连 OpenClaw/connector。
 * 契约（§5）：completed 徽章只在 deliveryRecord.status === "completed" 时显示。
 *
 * 卡片回答 4 个问题：
 *   1. 当前输入（plan.goal + scope）
 *   2. Hermes 决策与计划（plan + automationLevel + riskLevel + acceptanceCriteria）
 *   3. OpenClaw 执行证据（steps + actionReceipts + auditLogs + executionSummaries + deliveryRecord）
 *   4. 人工控制点（approvalStatus + 审批/取消/回滚按钮）
 */
import { useEffect, useState, useCallback, useRef } from "react";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  RotateCcw,
  X,
  ChevronDown,
  ChevronRight,
  FileText,
  Receipt,
  ScrollText,
  BookOpen,
} from "lucide-react";
import { apiClient } from "@/lib/api-client";
import type { WorkflowRunStatusResponse } from "@/lib/api-client";
import { POLLING_INTERVAL_MS, TERMINAL_STATUSES } from "@/lib/streaming-constants";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";

interface DeliveryCardProps {
  workflowRunId: string;
  onDismiss?: () => void;
}

// 终态集合（含 rollback/cancelled）— 复用 streaming-constants 并扩展
const DELIVERY_TERMINAL_STATUSES = new Set<string>([
  ...TERMINAL_STATUSES,
  "rolled_back",
  "awaiting_approval", // 审批等待态也算半终态，不再轮询（等用户操作）
]);

const statusConfig: Record<string, { label: string; color: string; icon: typeof CheckCircle2 }> = {
  completed: { label: "已完成", color: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400", icon: CheckCircle2 },
  partial: { label: "部分完成", color: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400", icon: AlertTriangle },
  failed: { label: "失败", color: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400", icon: XCircle },
  waiting_approval: { label: "待审批", color: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400", icon: Clock },
};

const rollbackStatusConfig: Record<string, { label: string; color: string }> = {
  unavailable: { label: "不可回滚", color: "bg-muted text-muted-foreground" },
  available: { label: "可回滚", color: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400" },
  requested: { label: "回滚已请求", color: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400" },
  "in-progress": { label: "回滚中", color: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400" },
  completed: { label: "已回滚", color: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" },
  failed: { label: "回滚失败", color: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400" },
};

export function DeliveryCard({ workflowRunId, onDismiss }: DeliveryCardProps) {
  const [data, setData] = useState<WorkflowRunStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [evidenceExpanded, setEvidenceExpanded] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getWorkflowRunStatus(workflowRunId);
      setData(res);
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载交付状态失败");
      return null;
    } finally {
      setLoading(false);
    }
  }, [workflowRunId]);

  // 轮询 + 终态自停（阶段 1 修复：消除"派发后静默"）
  useEffect(() => {
    let cancelled = false;
    const stopPolling = () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };

    const tick = async () => {
      if (cancelled) return;
      const res = await fetchData();
      if (res && DELIVERY_TERMINAL_STATUSES.has(res.status)) {
        stopPolling();
      }
    };

    // 立即拉一次
    void tick();
    // 启动轮询
    pollRef.current = setInterval(tick, POLLING_INTERVAL_MS);

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [fetchData]);

  const handleApprove = async () => {
    if (!data?.checkpointId) return;
    setActionLoading(true);
    try {
      await apiClient.decideApprovalCheckpoint(data.checkpointId, "approved", "user", "通过交付卡片审批", true);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "审批操作失败");
    } finally {
      setActionLoading(false);
    }
  };

  const handleReject = async () => {
    if (!data?.checkpointId) return;
    setActionLoading(true);
    try {
      await apiClient.decideApprovalCheckpoint(data.checkpointId, "rejected", "user", "通过交付卡片拒绝", true);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "拒绝操作失败");
    } finally {
      setActionLoading(false);
    }
  };

  const handleCancel = async () => {
    setActionLoading(true);
    try {
      await apiClient.cancelWorkflowRun(workflowRunId, "用户通过交付卡片取消", true);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "取消操作失败");
    } finally {
      setActionLoading(false);
    }
  };

  const handleRollback = async () => {
    const reason = window.prompt("请输入回滚原因（必填）");
    if (!reason || !reason.trim()) return;
    setActionLoading(true);
    try {
      await apiClient.requestDeliveryRollback(workflowRunId, reason, true, false);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "回滚请求失败");
    } finally {
      setActionLoading(false);
    }
  };

  // ---- 加载态：显示 skeleton，不显示假数据（契约 §1）----
  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          <span>加载交付状态...</span>
        </div>
      </div>
    );
  }

  // ---- 错误态：显示错误，不回退到假数据（契约 §1）----
  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-500/[0.04] p-4 shadow-sm">
        <div className="flex items-center gap-2 text-sm text-red-600">
          <XCircle className="size-4" />
          <span>{error || "无法加载交付状态"}</span>
        </div>
        <button
          type="button"
          onClick={() => void fetchData()}
          className="mt-2 text-xs text-muted-foreground hover:text-foreground underline"
        >
          重试
        </button>
      </div>
    );
  }

  const deliveryStatus = data.deliveryRecord?.status || null;
  const sMeta = deliveryStatus ? statusConfig[deliveryStatus] || statusConfig.partial : null;
  const rMeta = rollbackStatusConfig[data.rollback.status] || rollbackStatusConfig.unavailable;
  const canApprove = data.approvalStatus === "pending" && !!data.checkpointId;
  const canCancel = data.status === "running" || data.status === "waiting";
  const canRollback = data.rollback.available && data.rollback.status !== "completed" && data.rollback.status !== "in-progress";
  const criteria = data.deliveryRecord?.summary?.criteriaResults || [];

  return (
    <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
      {/* ---- 顶部：交付状态 + 固定 ID 字段 ---- */}
      <div className="border-b border-border px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="size-4 text-primary" />
            <span className="font-medium text-sm text-foreground">交付卡片</span>
            {sMeta && (
              <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${sMeta.color}`}>
                <sMeta.icon className="size-2.5" />
                {sMeta.label}
              </span>
            )}
            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${rMeta.color}`}>
              {rMeta.label}
            </span>
          </div>
          {onDismiss && (
            <button type="button" onClick={onDismiss} className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        {/* 固定展示字段（契约 §固定展示） */}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground font-mono">
          <span>taskId: <span className="text-foreground">{data.deliveryRecord?.summary?.taskId || data.plan?.planId?.replace("plan-", "task-") || "—"}</span></span>
          <span>run: <span className="text-foreground">{workflowRunId.slice(0, 12)}…</span></span>
          <span>auto: <span className="text-foreground">{data.automationLevel || "—"}</span></span>
          <span>risk: <span className="text-foreground">{data.riskLevel || "—"}</span></span>
          <span>approval: <span className="text-foreground">{data.approvalStatus || "—"}</span></span>
          <span>stream: <span className="text-foreground">{data.eventStreamStatus}</span></span>
          <span>receipt: <span className={data.deliveryRecord?.receiptCompleteness ? "text-green-600" : "text-red-600"}>{data.deliveryRecord?.receiptCompleteness ? "完整" : "缺失"}</span></span>
          <span>trace: <span className="text-foreground">{data.auditTraceId?.slice(0, 12) || "—"}</span></span>
        </div>
      </div>

      {/* ---- §1 当前输入 ---- */}
      <div className="border-b border-border px-4 py-3">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70 mb-1">1. 当前输入</div>
        <div className="text-sm text-foreground">{data.plan?.goal || "（无计划关联）"}</div>
        {data.plan && (
          <div className="mt-1 text-xs text-muted-foreground">范围: {data.plan.scope}</div>
        )}
      </div>

      {/* ---- §1.5 研究报告正文（仅 research.deliverable 路径填充；阶段 3 修复） ---- */}
      {data.researchReport && (
        <div className="border-b border-border px-4 py-3">
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70 mb-2">
            <BookOpen className="size-3" />
            研究报告正文
            <span
              className={`ml-auto inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                data.researchReport.presentationStatus === "published"
                  ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                  : data.researchReport.presentationStatus === "degraded"
                  ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {data.researchReport.presentationStatus}
            </span>
            {data.researchReport.qualityScore !== null && (
              <span className="text-[10px] text-muted-foreground ml-1">
                质量分 {Math.round(data.researchReport.qualityScore * 100)}
              </span>
            )}
          </div>
          {data.researchReport.title && (
            <div className="text-sm font-medium text-foreground mb-2">{data.researchReport.title}</div>
          )}
          {data.researchReport.summary && (
            <div className="text-sm text-foreground mb-3">{data.researchReport.summary}</div>
          )}
          {data.researchReport.sections.length > 0 ? (
            <div className="space-y-3">
              {data.researchReport.sections.map((s, i) => (
                <div key={i}>
                  {s.heading && (
                    <div className="text-xs font-semibold text-foreground mb-1">{s.heading}</div>
                  )}
                  <div className="text-xs text-foreground/90 prose prose-sm dark:prose-invert max-w-none">
                    <MarkdownRenderer content={s.content || ""} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            !data.researchReport.summary && (
              <div className="text-xs text-muted-foreground">（报告正文为空）</div>
            )
          )}
          <div className="mt-2 text-[10px] text-muted-foreground/70 font-mono">
            reportId: {data.researchReport.id.slice(0, 16)}… · revision: {data.researchReport.reportRevision?.slice(-12) || "—"} · schema: {data.researchReport.schemaVersion}
          </div>
        </div>
      )}

      {/* ---- §2 Hermes 决策与计划 ---- */}
      <div className="border-b border-border px-4 py-3">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70 mb-1">2. Hermes 决策与计划</div>
        {data.plan ? (
          <div className="space-y-1.5 text-xs">
            <div className="flex gap-2">
              <span className="text-muted-foreground shrink-0">决策:</span>
              <span className="text-foreground">auto={data.automationLevel || "—"}, risk={data.riskLevel || "—"}</span>
            </div>
            <div className="flex gap-2">
              <span className="text-muted-foreground shrink-0">步骤:</span>
              <div className="flex flex-wrap gap-1">
                {data.plan.steps.map((s) => {
                  const stepRun = data.steps.find((sr) => sr.nodeId === s.id);
                  const stepColor = stepRun?.status === "completed" ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                    : stepRun?.status === "failed" ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                    : stepRun?.status === "running" ? "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400"
                    : "bg-muted text-muted-foreground";
                  return (
                    <span key={s.id} className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] ${stepColor}`}>
                      {s.label}
                    </span>
                  );
                })}
              </div>
            </div>
            <div className="flex gap-2">
              <span className="text-muted-foreground shrink-0">验收标准:</span>
              <div className="space-y-0.5">
                {criteria.length > 0 ? criteria.map((c) => (
                  <div key={c.criterionId} className="flex items-center gap-1">
                    {c.status === "passed" ? <CheckCircle2 className="size-3 text-green-500" />
                      : c.status === "failed" ? <XCircle className="size-3 text-red-500" />
                      : <Clock className="size-3 text-amber-500" />}
                    <span>{c.description}</span>
                    {c.failureReason && <span className="text-red-500">— {c.failureReason}</span>}
                  </div>
                )) : (
                  <div className="flex flex-wrap gap-1">
                    {data.plan.acceptanceCriteria.map((c, i) => (
                      <span key={i} className="text-muted-foreground">• {typeof c === "string" ? c : (c && typeof c === "object" && "description" in c ? String((c as { description: unknown }).description) : String(c))}</span>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {data.plan.risks.length > 0 && (
              <div className="flex gap-2">
                <span className="text-muted-foreground shrink-0">风险:</span>
                <span>{data.plan.risks.map((r) => `${r.description} (${r.severity})`).join(", ")}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">（无交付计划）</div>
        )}
      </div>

      {/* ---- §3 OpenClaw 执行证据 ---- */}
      <div className="border-b border-border px-4 py-3">
        <button
          type="button"
          onClick={() => setEvidenceExpanded(!evidenceExpanded)}
          className="flex w-full items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70 hover:text-foreground"
        >
          {evidenceExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          3. OpenClaw 执行证据
        </button>
        {evidenceExpanded && (
          <div className="mt-2 space-y-2 text-xs">
            {/* ActionReceipt 证据 */}
            <div className="space-y-1">
              <div className="flex items-center gap-1 text-muted-foreground">
                <Receipt className="size-3" />
                <span>回执 ({data.actionReceipts.length})</span>
              </div>
              {data.actionReceipts.length === 0 ? (
                <div className="text-muted-foreground/50 pl-4">无回执</div>
              ) : (
                data.actionReceipts.slice(0, 5).map((r) => (
                  <div key={r.receiptId} className="flex items-center gap-2 pl-4 font-mono">
                    <span className={r.outcome === "success" ? "text-green-600" : "text-red-600"}>{r.outcome}</span>
                    <span className="text-muted-foreground">{r.connectorId || "—"}</span>
                    <span className="text-muted-foreground/50">{r.receiptHash.slice(0, 12)}…</span>
                  </div>
                ))
              )}
            </div>
            {/* DeliverySummary 证据 */}
            {data.deliveryRecord && (
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-muted-foreground">
                  <ScrollText className="size-3" />
                  <span>交付裁定</span>
                </div>
                <div className="pl-4 space-y-0.5">
                  <div>状态: <span className="text-foreground">{data.deliveryRecord.status}</span></div>
                  <div>receiptIntegrity: <span className={data.deliveryRecord.receiptIntegrity ? "text-green-600" : "text-red-600"}>{String(data.deliveryRecord.receiptIntegrity)}</span></div>
                  <div>receiptCount: <span className="text-foreground">{data.deliveryRecord.summary.receiptCount}</span></div>
                  <div>evaluatedBy: <span className="text-foreground">{data.deliveryRecord.summary.evaluatedBy}</span></div>
                  <div>evaluatedAt: <span className="text-foreground">{new Date(data.deliveryRecord.evaluatedAt).toLocaleString()}</span></div>
                </div>
              </div>
            )}
            {/* ExecutionSummary 证据 */}
            {data.executionSummaries.length > 0 && (
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-muted-foreground">
                  <ScrollText className="size-3" />
                  <span>执行摘要 ({data.executionSummaries.length})</span>
                </div>
                {data.executionSummaries.map((s) => (
                  <div key={s.summaryId} className="pl-4 flex items-center gap-2">
                    <span className={s.finalStatus === "completed" ? "text-green-600" : "text-red-600"}>{s.finalStatus}</span>
                    <span className="text-muted-foreground">events: {s.eventCount}</span>
                  </div>
                ))}
              </div>
            )}
            {/* AuditLog 证据（最近 3 条） */}
            {data.auditLogs.length > 0 && (
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-muted-foreground">
                  <ScrollText className="size-3" />
                  <span>审计日志 ({data.auditLogs.length})</span>
                </div>
                {data.auditLogs.slice(0, 3).map((log) => (
                  <div key={log.auditId} className="pl-4 text-muted-foreground">
                    <span className="font-mono text-[10px]">{log.action}</span>
                    {log.detail && <span className="ml-1">— {log.detail.slice(0, 60)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ---- §4 人工控制点 + 操作按钮 ---- */}
      <div className="px-4 py-3">
        <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70 mb-2">4. 人工控制点</div>
        <div className="flex flex-wrap items-center gap-2">
          {canApprove && (
            <>
              <button
                type="button"
                onClick={handleApprove}
                disabled={actionLoading}
                className="inline-flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                <ShieldCheck className="size-3" />
                批准
              </button>
              <button
                type="button"
                onClick={handleReject}
                disabled={actionLoading}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <ShieldAlert className="size-3" />
                拒绝
              </button>
            </>
          )}
          {canCancel && (
            <button
              type="button"
              onClick={handleCancel}
              disabled={actionLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted/80 disabled:opacity-50"
            >
              <X className="size-3" />
              取消
            </button>
          )}
          {canRollback && (
            <button
              type="button"
              onClick={handleRollback}
              disabled={actionLoading}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              <RotateCcw className="size-3" />
              请求回滚
            </button>
          )}
          {actionLoading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
        </div>

        {/* 回滚计划与状态（契约 §每项可回滚交付必须展示） */}
        {data.rollback.rollbackPlan && (
          <div className="mt-2 rounded-lg bg-muted/50 p-2 text-xs">
            <div className="flex items-center gap-1 text-muted-foreground">
              <RotateCcw className="size-3" />
              <span>回滚计划: {rMeta.label}</span>
            </div>
            <div className="mt-0.5 text-foreground">{data.rollback.rollbackPlan}</div>
            {data.rollback.reason && (
              <div className="mt-0.5 text-red-600">原因: {data.rollback.reason}</div>
            )}
            {data.rollback.evidence.length > 0 && (
              <div className="mt-1 space-y-0.5">
                <div className="text-muted-foreground">回滚证据:</div>
                {data.rollback.evidence.map((e, i) => (
                  <div key={i} className="pl-2 font-mono text-[10px] text-muted-foreground">
                    [{e.type}] {e.id} — {e.description}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {!data.rollback.available && data.rollback.reason && (
          <div className="mt-2 text-xs text-muted-foreground">
            回滚不可用: {data.rollback.reason}
          </div>
        )}
      </div>
    </div>
  );
}
