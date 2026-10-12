"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  XCircle,
  RotateCcw,
  ArrowLeft,
  ShieldAlert,
  Sparkles,
  Layers,
  Terminal,
  Activity,
  UserCheck,
  AlertCircle,
  Check
} from "lucide-react";
import { toast } from "sonner";
import { PageTransition } from "@/components/common/PageTransition";
import { cn } from "@/lib/utils";
import { apiClient, ConfirmationRequiredError, fetchWithWorkspace } from "@/lib/api-client";
import type { HarnessProposal } from "@orrix/agent-os/event-contracts";

interface SnapshotDetail {
  agentId: string;
  canDo: string[];
  cannotDo: string[];
  bindConnectors: string[];
  bindSkills: string[];
  harnessVersion: string;
  snapshotAt: string;
}

interface CanaryMetrics {
  monitorSince?: string;
  totalLogs: number;
  totalErrors: number;
  errorRate: number;
  recentErrors?: Array<{ taskName?: string; createdAt: string; detail: string }>;
}

type CamelProposal = HarnessProposal & {
  canaryId?: string;
  canaryMetrics?: CanaryMetrics;
};

interface ApprovalsDetailClientProps {
  initialProposal: HarnessProposal;
  id: string;
  canaryThresholds?: {
    abortErrorRate: number;
    promotionErrorRate: number;
    promotionSuccessRate: number;
  };
}

export default function ApprovalsDetailClient({ initialProposal, id, canaryThresholds }: ApprovalsDetailClientProps) {
  const abortThreshold = canaryThresholds?.abortErrorRate ?? 0.20;
  const router = useRouter();
  const queryClient = useQueryClient();
  const [proposal, setProposal] = useState<HarnessProposal>(initialProposal);
  const [metrics, setMetrics] = useState<CanaryMetrics | null>(initialProposal.status === "canary" ? (initialProposal as CamelProposal).canaryMetrics ?? null : null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // L3 二次确认弹窗状态
  const [pendingL3Confirm, setPendingL3Confirm] = useState(false);

  const fetchMetrics = async (proposalId: string) => {
    try {
      const data = await apiClient.getProposal(proposalId);
      if (data?.proposal) {
        const p = data.proposal as CamelProposal;
        if (p.canaryMetrics) setMetrics(p.canaryMetrics);
      }
    } catch (e) {
      console.error("Failed to load canary metrics:", e);
    }
  };

  useEffect(() => {
    if (proposal.status === "canary") {
      fetchMetrics(id);
      // 30秒轮询灰度指标
      const interval = setInterval(() => fetchMetrics(id), 30000);
      return () => clearInterval(interval);
    }
  }, [id, proposal.status]);

  const handleAction = async (action: "approve" | "reject" | "rollback", confirmL3 = false) => {
    setIsSubmitting(true);
    const toastId = toast.loading("正在处理提案决策...");
    try {
      if (action === "rollback") {
        const canaryId = (proposal as CamelProposal).canaryId;
        if (!canaryId) {
          throw new Error("未找到关联的 Canary，无法执行回滚");
        }
        const res = await fetchWithWorkspace("/api/rollbacks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            canaryId,
            reason: "Canary 阶段人工手动撤销提案并回滚快照",
            confirm: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || data.message || "请求失败");
      } else {
        const result = await apiClient.reviewProposal(id, action, "Admin", confirmL3);
        if (!result || !result.proposal) throw new Error("操作失败");
      }
      setPendingL3Confirm(false);

      // 审批即时反馈：提案应用（connector_policy / memory_policy 等分支）已随决策同步落盘，
      // 立即失效目标视图缓存，返回智能体详情/连接器页即刻可见（approve 应用、rollback 还原）
      queryClient.invalidateQueries({ queryKey: ["agent"] });
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });

      toast.success(
        action === "approve"
          ? "提案已审批通过，已进入灰度观察期 (Canary)！"
          : action === "reject"
            ? "提案已被拒绝并归档。"
            : "提案状态与关联 Agent 快照已完成一键回滚。",
        { id: toastId }
      );

      if (action === "reject" || action === "rollback") {
        router.push("/approvals");
      } else {
        const updatedData = await apiClient.getProposals();
        const found = ((updatedData.proposals || []) as HarnessProposal[]).find((p) => p.id === id);
        if (found) {
          setProposal(found);
          if (found.status === "canary") {
            fetchMetrics(id);
          } else {
            setMetrics(null);
          }
        }
      }
    } catch (err) {
      setIsSubmitting(false);
      // L3 二次确认：弹确认框而非直接报错
      if (err instanceof ConfirmationRequiredError) {
        setPendingL3Confirm(true);
        return;
      }
      toast.error(`决策处理失败: ${err instanceof Error ? err.message : "未知错误"}`, { id: toastId });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApproveClick = () => {
    const autoLevel = proposal.proposedChange?.automationLevel || "L2";
    if (autoLevel === "L4") {
      toast.error("L4 操作绝对禁止自动执行，须由人工在源业务系统发起");
      return;
    }
    if (autoLevel === "L3") {
      setPendingL3Confirm(true);
      return;
    }
    handleAction("approve", false);
  };

  const snapshot: SnapshotDetail | null = proposal.previousSnapshot as SnapshotDetail | null;

  return (
    <>
      <PageTransition>
        <div className="p-6 max-w-6xl mx-auto space-y-6 pb-12">
          {/* 返回头 */}
          <button
            onClick={() => router.push("/approvals")}
            className="text-muted-foreground hover:text-foreground text-xs font-medium flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="size-3.5" /> 返回审批列表
          </button>

          {/* 主标题头 */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-6">
            <div className="space-y-1.5">
              <div className="flex items-center gap-3">
                <span className="text-xs font-mono font-bold text-muted-foreground bg-accent/40 rounded px-2.5 py-0.5">
                  {proposal.proposalId}
                </span>
                <span className={cn(
                  "text-[10px] px-2 py-0.5 rounded-full font-semibold border",
                  (() => {
                    // ── v3.00.07-beta 修复：8 个 status 全部映射文案，消灭 fallthrough 错位
                    //    （修复前：rejected 错显示为「已激活」，approved 也错显示为「已激活」）
                    switch (proposal.status) {
                      case "draft":        return "bg-warning/10 text-warning border-warning/20";
                      case "pending":      return "bg-warning/10 text-warning border-warning/20";
                      case "approved":     return "bg-info/10 text-info border-info/20";
                      case "canary":       return "bg-info/10 text-info border-info/20 animate-pulse";
                      case "active":       return "bg-success/10 text-success border-success/20";
                      case "rejected":     return "bg-danger/10 text-danger border-danger/20";
                      case "rolled-back":  return "bg-danger/10 text-danger border-danger/20";
                      case "deprecated":   return "bg-accent text-hint border-border";
                      default:             return "bg-accent text-hint border-border";
                    }
                  })()
                )}>
                  {proposal.status === "draft" ? "待审批 (Draft)" :
                   proposal.status === "pending" ? "待审批 (Pending)" :
                   proposal.status === "approved" ? "已批准" :
                   proposal.status === "canary" ? "灰度观察中 (Canary)" :
                   proposal.status === "active" ? "已激活" :
                   proposal.status === "rejected" ? "已拒绝" :
                   proposal.status === "rolled-back" ? "已回滚 (Rolled Back)" :
                   proposal.status === "deprecated" ? "已弃用" :
                   proposal.status}
                </span>
              </div>
              <h1 className="text-foreground text-xl font-bold tracking-tight break-words">
                {proposal.problemStatement}
              </h1>
              <p className="text-hint text-xs">
                自演化决策规则触发时间：{new Date(proposal.createdAt).toLocaleString()} · 触发源：{proposal.triggeredBy === "auto" ? "ORRIX Core 评估引擎" : "人工手动"}
              </p>
            </div>

            {/* 审批与回滚决策操作栏 */}
            <div className="flex items-center gap-2">
              {(proposal.status === "draft" || proposal.status === "pending") && (
                <>
                  <button
                    disabled={isSubmitting}
                    onClick={() => handleAction("reject")}
                    className="bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <XCircle className="size-4" /> 拒绝提案
                  </button>
                  <button
                    disabled={isSubmitting}
                    onClick={handleApproveClick}
                    className="bg-primary hover:bg-primary/95 text-primary-foreground rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors  disabled:opacity-50"
                  >
                    <CheckCircle2 className="size-4" /> 批准并加入灰度
                  </button>
                </>
              )}

              {/* ── v3.00.07-beta 数据链补完：approved 状态提供「启动 Canary」入口
               *  修复前：approved proposal 在 detail 页无任何操作按钮，无法进入 canary
               *  修复后：调 POST /api/harness/proposals/[id]/canary → status=canary */}
              {proposal.status === "approved" && (
                <>
                  <button
                    disabled={isSubmitting}
                    onClick={async () => {
                      setIsSubmitting(true);
                      const tid = toast.loading("正在启动 Canary 观察期...");
                      try {
                        const result = await apiClient.startProposalCanary(id);
                        toast.success(
                          `Canary 已启动，${result.canaryStartedAt ? "进入" : ""}灰度观察期`,
                          { id: tid },
                        );
                        // 刷新本地 proposal 状态
                        const updatedData = await apiClient.getProposals();
                        const found = ((updatedData.proposals || []) as HarnessProposal[]).find(
                          (p) => p.id === id,
                        );
                        if (found) {
                          setProposal(found);
                          if (found.status === "canary") fetchMetrics(id);
                        }
                      } catch (err) {
                        toast.error(`Canary 启动失败: ${err instanceof Error ? err.message : "未知错误"}`, { id: tid });
                      } finally {
                        setIsSubmitting(false);
                      }
                    }}
                    className="bg-info hover:bg-info/95 text-info-foreground rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors  disabled:opacity-50"
                    title="启动 Canary 灰度观察期（必填）"
                  >
                    <Activity className="size-4" /> 启动 Canary 灰度观察
                  </button>
                  <button
                    disabled={isSubmitting}
                    onClick={() => handleAction("reject")}
                    className="bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <XCircle className="size-4" /> 拒绝提案
                  </button>
                </>
              )}

              {proposal.status === "canary" && (
                <>
                  <button
                    disabled={isSubmitting}
                    onClick={() => handleAction("reject")}
                    className="bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <XCircle className="size-4" /> 终止并拒绝
                  </button>
                  <button
                    disabled={isSubmitting}
                    onClick={() => handleAction("rollback")}
                    className="bg-danger/10 hover:bg-danger/20 border border-danger/30 text-danger rounded-md px-4 py-2 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <RotateCcw className="size-4 animate-spin-hover" /> 撤销回滚 (Rollback)
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 看板基本字段网格 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-card border border-border rounded-lg p-4 space-y-1">
              <span className="text-[10px] text-hint flex items-center gap-1">
                <Layers className="size-3.5" /> 升级组件类型
              </span>
              <p className="text-foreground text-sm font-semibold">{proposal.proposedChange?.targetComponent}</p>
            </div>
            <div className="bg-card border border-border rounded-lg p-4 space-y-1">
              <span className="text-[10px] text-hint flex items-center gap-1">
                <Activity className="size-3.5" /> 预期降低指标影响
              </span>
              <p className="text-foreground text-sm font-semibold">{proposal.estimatedImpact}</p>
            </div>
            <div className="bg-card border border-border rounded-lg p-4 space-y-1">
              <span className="text-[10px] text-hint flex items-center gap-1">
                <UserCheck className="size-3.5" /> 需要人类审批审核
              </span>
              <p className="text-foreground text-sm font-semibold">{proposal.requiresHumanApproval ? "必须经过授权" : "允许自动演化"}</p>
            </div>
          </div>

          {/* Canary 灰度指标实时监控卡片 */}
          {proposal.status === "canary" && metrics && (
            <div className="bg-card border border-border rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="size-4 text-info animate-pulse" />
                  <h3 className="text-foreground font-semibold text-sm">Canary 灰度指标实时监控</h3>
                </div>
                <span className="text-[10px] text-hint">
                  监控起点：{new Date(metrics.monitorSince || proposal.reviewedAt || proposal.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-accent/20 rounded-lg p-3 space-y-1">
                  <span className="text-[10px] text-hint">灰度运行次数</span>
                  <p className="text-foreground text-lg font-mono font-semibold">{metrics.totalLogs}</p>
                </div>
                <div className="bg-accent/20 rounded-lg p-3 space-y-1">
                  <span className="text-[10px] text-hint">异常/错误数</span>
                  <p className="text-foreground text-lg font-mono font-semibold">{metrics.totalErrors}</p>
                </div>
                <div className="bg-accent/20 rounded-lg p-3 space-y-1">
                  <span className="text-[10px] text-hint">当前失败率</span>
                  <p className={cn("text-lg font-mono font-semibold", metrics.errorRate > abortThreshold ? "text-danger animate-pulse" : "text-success")}>
                    {(metrics.errorRate * 100).toFixed(1)}%
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-hint">
                  <span>灰度失败率指示条（红线 {(abortThreshold * 100).toFixed(1)}%）</span>
                  <span>{(metrics.errorRate * 100).toFixed(1)}% / {(abortThreshold * 100).toFixed(1)}%</span>
                </div>
                <div className="w-full bg-accent/35 rounded-full h-2 overflow-hidden relative">
                  <div className="absolute top-0 bottom-0 w-0.5 bg-danger/50 z-10" style={{ left: `${abortThreshold * 100}%` }} title={`${(abortThreshold * 100).toFixed(1)}% 警界线`} />
                  <div
                    className={cn("h-full transition-all duration-500", metrics.errorRate > abortThreshold ? "bg-danger" : "bg-info")}
                    style={{ width: `${Math.min(metrics.errorRate * 100, 100)}%` }}
                  />
                </div>
              </div>

              {metrics.totalLogs >= 5 && metrics.errorRate > abortThreshold && (
                <div className="bg-danger/10 border border-danger/20 rounded-lg p-3 flex gap-2">
                  <ShieldAlert className="text-danger size-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-danger text-xs font-bold">灰度期失败率超标报警</p>
                    <p className="text-muted-foreground text-[10px] mt-0.5 leading-snug">
                      当前灰度运行次数已达 {metrics.totalLogs} 次，且失败率已达 {(metrics.errorRate * 100).toFixed(1)}%（超出 {(abortThreshold * 100).toFixed(1)}% 红线）。
                      系统将在下一次定时评估时自动触发快照回滚。您也可以手动点击上方&quot;撤销回滚 (Rollback)&quot;按钮立即恢复。
                    </p>
                  </div>
                </div>
              )}

              {metrics.recentErrors && metrics.recentErrors.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-border/40">
                  <h4 className="text-xs font-semibold text-foreground">最近发生的异常详情</h4>
                  <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                    {metrics.recentErrors.map((err, idx) => (
                      <div key={idx} className="bg-accent/20 border border-border/40 rounded p-2 text-[10px] space-y-1">
                        <div className="flex items-center justify-between text-hint font-mono">
                          <span>任务: {err.taskName || "未知"}</span>
                          <span>{new Date(err.createdAt).toLocaleString()}</span>
                        </div>
                        <p className="text-foreground font-mono whitespace-pre-wrap break-all">{err.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 核心 Diff 对比区域 */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="text-primary size-4 shrink-0" />
              <h3 className="text-foreground font-semibold text-sm">Harness Bundle 配置变更对比 (Diff)</h3>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-card border border-border rounded-lg overflow-hidden flex flex-col">
                <div className="bg-accent/40 border-b border-border px-4 py-3 flex items-center justify-between">
                  <span className="text-foreground text-xs font-bold flex items-center gap-1">
                    <Terminal className="size-3.5 text-muted-foreground" />
                    变更前快照 (Before Snapshot)
                  </span>
                  <span className="text-[10px] text-hint font-mono">
                    {snapshot ? `Version: ${snapshot.harnessVersion}` : "v1.0.0"}
                  </span>
                </div>
                <div className="p-4 space-y-4 flex-1">
                  {snapshot ? (
                    <div className="space-y-4">
                      <div className="space-y-1.5">
                        <h5 className="text-xs text-hint font-medium">允许动作 (canDo)</h5>
                        <div className="flex flex-wrap gap-1.5">
                          {(snapshot.canDo ?? []).map((item, index) => (
                            <span key={index} className="text-[10px] font-mono bg-accent/50 text-foreground border border-border rounded px-2 py-0.5">
                              {item}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <h5 className="text-xs text-hint font-medium">禁止动作 (cannotDo)</h5>
                        <div className="flex flex-wrap gap-1.5">
                          {(snapshot.cannotDo ?? []).length === 0 ? (
                            <span className="text-[10px] text-muted-foreground italic">无特别限制</span>
                          ) : (
                            snapshot.cannotDo.map((item, index) => (
                              <span key={index} className="text-[10px] font-mono bg-danger/10 text-danger border border-danger/20 rounded px-2 py-0.5">
                                {item}
                              </span>
                            ))
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-4 border-t border-border/40 pt-3">
                        <div className="space-y-1">
                          <span className="text-[10px] text-hint">绑定的连接器 (Connectors)</span>
                          <div className="text-[10px] text-foreground font-mono space-y-0.5 break-words">
                            {(snapshot.bindConnectors ?? []).length === 0 ? "暂无" : snapshot.bindConnectors.map((c, i) => (
                              <div key={i}>· {c}</div>
                            ))}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <span className="text-[10px] text-hint">绑定的技能集 (Skills)</span>
                          <div className="text-[10px] text-foreground font-mono space-y-0.5 break-words">
                            {(snapshot.bindSkills ?? []).length === 0 ? "暂无" : snapshot.bindSkills.map((s, i) => (
                              <div key={i}>· {s}</div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-hint italic">无关联智能体快照备份</p>
                  )}
                </div>
              </div>

              <div className="bg-primary/5 border border-primary/20 rounded-lg overflow-hidden flex flex-col">
                <div className="bg-primary/10 border-b border-primary/20 px-4 py-3 flex items-center justify-between">
                  <span className="text-primary text-xs font-bold flex items-center gap-1">
                    <Sparkles className="size-3.5 text-primary" />
                    提案升级策略 (After Proposal)
                  </span>
                  <span className="text-[10px] text-primary/80 font-mono">
                    Automation: {proposal.proposedChange?.automationLevel || "L2"}
                  </span>
                </div>
                <div className="p-4 space-y-4 flex-1">
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <h5 className="text-xs text-primary/80 font-medium">调整变更方案</h5>
                      <div className="bg-background border border-primary/20 rounded-lg p-3">
                        <p className="text-foreground text-xs leading-relaxed font-semibold break-words">
                          {proposal.proposedChange?.description}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <h5 className="text-xs text-primary/80 font-medium">回滚补偿方案 (Rollback Plan)</h5>
                      <div className="bg-background border border-border rounded-lg p-3">
                        <p className="text-muted-foreground text-xs leading-relaxed break-words">
                          {proposal.rollbackPlan || "如遇不可控运行失败，触发一键回撤快照版本机制。"}
                        </p>
                      </div>
                    </div>

                    <div className="bg-warning/10 border border-warning/20 rounded-lg p-3 flex gap-2">
                      <ShieldAlert className="text-warning size-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-warning text-xs font-bold">自演化安全提示</p>
                        <p className="text-muted-foreground text-[10px] mt-0.5 leading-snug">
                          提案一经执行，将对关联智能体的底座运行策略进行实时更新发布。
                          建议在发布后 72 小时内针对相关 service 和 API 回调指标保持追踪。
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </PageTransition>

      {/* L3 高风险二次确认弹窗 */}
      {pendingL3Confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-lg shadow-lg p-6 max-w-md w-full mx-4 space-y-4">
            <div className="flex items-center gap-3">
              <AlertCircle className="text-warning size-6 shrink-0" />
              <div>
                <h3 className="text-foreground text-sm font-bold">L3 高风险操作确认</h3>
                <p className="text-muted-foreground text-xs mt-0.5">
                  此操作为 L3 高风险，确认批准后将立即生效，无法撤销。
                </p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground font-mono bg-accent/30 rounded-lg p-2">
              {proposal.proposalId} · {proposal.problemStatement}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingL3Confirm(false)}
                className="border border-border text-muted-foreground hover:bg-accent inline-flex items-center rounded-lg px-4 py-2 text-sm font-medium transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => handleAction("approve", true)}
                className="bg-warning hover:bg-warning/90 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-black transition-colors"
              >
                <Check className="size-4" />
                确认批准
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
