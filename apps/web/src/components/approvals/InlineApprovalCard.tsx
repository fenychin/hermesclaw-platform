"use client";

/**
 * InlineApprovalCard — 通用就地审批卡片（2026-10-17 审批流简化）
 *
 * 在触发审批的现场（弹窗/抽屉/结果页）直接完成决策，不跳转审批中心：
 *   - GET /api/approvals/[id] 拉取单条详情（actionSummary / riskLevel / 等级 / 状态）
 *   - 决策走既有 POST /api/approvals/[id]/decide —— 状态机、多签、自审隔离、
 *     L3 二次确认（ConfirmRequiredDialog）、审计链与 apply 钩子全部原样复用
 *   - 决策后失效 agent / brain-connectors 查询缓存并回调 onDecided
 *
 * 治理边界：本组件只改交互形态（就地），不改变任何审批的强制性与审计。
 */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldAlert,
  Clock,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiClient, ConfirmationRequiredError, fetchWithWorkspace } from "@/lib/api-client";
import { ConfirmRequiredDialog } from "@/components/common/confirm-required-dialog";
import { classifyCheckpoint } from "@/lib/approvals/classify";
import { buildApprovalCenterPath } from "@/lib/approvals/deep-link";

interface CheckpointDetail {
  checkpointId: string;
  status: string;
  riskLevel: string | null;
  automationLevel: string | null;
  actionSummary: string | null;
  triggerReason?: string | null;
  expiresAt?: string | null;
  inputSnapshot?: Record<string, unknown> | null;
}

export function InlineApprovalCard({
  checkpointId,
  onDecided,
  returnTo,
  className,
}: {
  checkpointId: string;
  /** 决策完成回调（approved / rejected） */
  onDecided?: (decision: "approved" | "rejected") => void;
  /** 「前往审批中心」深链携带的回流路径 */
  returnTo?: string;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [checkpoint, setCheckpoint] = useState<CheckpointDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState<"approved" | "rejected" | null>(null);
  const [confirmFor, setConfirmFor] = useState<"approved" | "rejected" | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      try {
        const res = await fetchWithWorkspace(`/api/approvals/${encodeURIComponent(checkpointId)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error ?? `HTTP ${res.status}`);
        if (!cancelled) setCheckpoint(json.data as CheckpointDetail);
      } catch (err) {
        if (!cancelled) {
          setCheckpoint({
            checkpointId,
            status: "error",
            riskLevel: null,
            automationLevel: null,
            actionSummary: err instanceof Error ? err.message : "审批详情加载失败",
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [checkpointId]);

  const decide = async (decision: "approved" | "rejected", confirm = false) => {
    if (deciding) return;
    setDeciding(decision);
    const toastId = toast.loading(decision === "approved" ? "正在批准…" : "正在拒绝…");
    try {
      await apiClient.decideApprovalCheckpoint(checkpointId, decision, "", "", confirm);
      toast.success(decision === "approved" ? "已批准，联动生效中" : "已拒绝该审批", { id: toastId });
      // 服务端联动应用 <100ms，立即失效目标视图缓存（与审批中心同款策略）
      queryClient.invalidateQueries({ queryKey: ["agent"] });
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
      setCheckpoint((prev) => (prev ? { ...prev, status: decision } : prev));
      onDecided?.(decision);
    } catch (err) {
      toast.dismiss(toastId);
      if (err instanceof ConfirmationRequiredError && !confirm) {
        setConfirmFor(decision);
        return;
      }
      toast.error(err instanceof Error ? `决策失败：${err.message}` : "决策失败");
    } finally {
      setDeciding(null);
    }
  };

  if (loading) {
    return (
      <div className={cn("flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground", className)}>
        <Loader2 className="size-3.5 animate-spin" />
        正在加载审批详情…
      </div>
    );
  }

  const isPending = checkpoint?.status === "pending";
  const isDecided = checkpoint?.status === "approved" || checkpoint?.status === "rejected";
  const tier = checkpoint ? classifyCheckpoint(checkpoint) : "critical-gate";

  return (
    <div
      className={cn(
        "rounded-lg border bg-card px-4 py-3 space-y-3",
        isPending ? "border-brand/30" : "border-border",
        className,
      )}
    >
      {/* 摘要行 */}
      <div className="flex items-start gap-2">
        <ShieldAlert className={cn("size-4 shrink-0 mt-0.5", tier === "critical-gate" ? "text-danger" : "text-brand")} />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-foreground leading-relaxed line-clamp-2">
            {checkpoint?.actionSummary ?? "（无摘要）"}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px] text-muted-foreground">
            <span className="font-mono">{checkpointId.slice(0, 16)}…</span>
            {checkpoint?.riskLevel && (
              <span
                className={cn(
                  "px-1.5 py-0.5 rounded-full font-bold border",
                  checkpoint.riskLevel === "high" || checkpoint.riskLevel === "critical"
                    ? "bg-danger/10 text-danger border-danger/20"
                    : checkpoint.riskLevel === "medium"
                      ? "bg-warning/10 text-warning border-warning/20"
                      : "bg-success/10 text-success border-success/20",
                )}
              >
                {checkpoint.riskLevel.toUpperCase()}
              </span>
            )}
            {checkpoint?.automationLevel && (
              <span className="bg-primary/10 text-primary border border-primary/20 px-1.5 py-0.5 rounded-full font-bold">
                {checkpoint.automationLevel}
              </span>
            )}
            {tier === "critical-gate" && (
              <span className="text-danger font-medium">重要审批 · 含二次确认</span>
            )}
          </div>
        </div>
      </div>

      {/* 终态 */}
      {isDecided && (
        <div
          className={cn(
            "flex items-center gap-1.5 text-xs font-medium",
            checkpoint?.status === "approved" ? "text-success" : "text-danger",
          )}
        >
          {checkpoint?.status === "approved" ? (
            <CheckCircle2 className="size-3.5" />
          ) : (
            <XCircle className="size-3.5" />
          )}
          {checkpoint?.status === "approved" ? "已批准" : "已拒绝"}
        </div>
      )}

      {/* 操作区（仅 pending） */}
      {isPending && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => decide("approved")}
            disabled={!!deciding}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {deciding === "approved" ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
            批准
          </button>
          <button
            type="button"
            onClick={() => decide("rejected")}
            disabled={!!deciding}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:border-danger/40 hover:text-danger transition-colors disabled:opacity-50"
          >
            {deciding === "rejected" ? <Loader2 className="size-3 animate-spin" /> : <XCircle className="size-3" />}
            拒绝
          </button>
          <a
            href={buildApprovalCenterPath({ checkpoint: checkpointId, returnTo })}
            className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          >
            前往审批中心 <ExternalLink className="size-3" />
          </a>
        </div>
      )}

      {/* 失效提示 */}
      {checkpoint?.status === "expired" && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock className="size-3.5" />
          该审批已过期，请重新发起
        </div>
      )}

      {/* L3 二次确认（与审批中心同一组件/同一状态机） */}
      <ConfirmRequiredDialog
        open={!!confirmFor}
        actionName={confirmFor === "rejected" ? "拒绝该审批" : "批准并放行该动作"}
        riskHint={confirmFor === "rejected" ? "拒绝后将联动取消关联动作，状态不可自动回滚。" : "批准后动作将立即执行，无法撤销。"}
        onConfirm={async () => {
          const target = confirmFor;
          setConfirmFor(null);
          if (target) await decide(target, true);
        }}
        onCancel={() => setConfirmFor(null)}
      />
    </div>
  );
}
