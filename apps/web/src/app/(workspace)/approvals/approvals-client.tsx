"use client";

import { useState, useEffect, useCallback, startTransition, Fragment } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ClipboardCheck,
  Clock,
  ArrowRight,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  RefreshCw,
  User,
  Shield,
  ExternalLink,
  Activity,
  Undo2,
  ShieldAlert,
  ListChecks,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmRequiredDialog } from "@/components/common/confirm-required-dialog";
import { cn } from "@/lib/utils";
import { apiClient, ConfirmationRequiredError, fetchWithWorkspace } from "@/lib/api-client";
import type { HarnessProposal } from "@orrix/agent-os/event-contracts";
import { useWorkspaceData } from "@/hooks/use-workspace";
import type { ApprovalCheckpoint, ApprovalChecklistItem } from "./page";
import { classifyCheckpoint } from "@/lib/approvals/classify";
import { sanitizeReturnTo } from "@/lib/approvals/deep-link";
import {
  PolicySnapshotVersion,
  AuditTraceId,
  EvidenceBadges,
} from "@/components/common/evidence-badges";

interface ApprovalsClientProps {
  initialCheckpoints: ApprovalCheckpoint[];
  initialProposals: HarnessProposal[];
  currentUser: {
    id: string;
    email: string;
    role: string;
  };
}

export default function ApprovalsClient({ initialCheckpoints, initialProposals, currentUser }: ApprovalsClientProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [activeCategory, setActiveCategory] = useState<"proposals" | "checkpoints" | "all">("proposals");

  // v3.44.10-dev 上线闭环：URL ?checkpoint=xxx → 自动切到 checkpoints 列表 + 展开高亮该条
  const checkpointParam = searchParams?.get("checkpoint") ?? null;
  // 2026-10-17 审批流简化：?taskId= 按工作流任务过滤（项目看板卡片入口）；
  // ?returnTo= 决策完成后回流来源页（白名单校验，仅站内相对路径）
  const taskIdParam = searchParams?.get("taskId") ?? null;
  const returnToParam = searchParams?.get("returnTo") ?? null;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeRejectId, setActiveRejectId] = useState<string | null>(null);
  const [rejectComment, setRejectComment] = useState<string>("");
  // M4：发布审核"要求修改"（changes_requested）理由填写状态
  const [activeChangesId, setActiveChangesId] = useState<string | null>(null);
  const [changesComment, setChangesComment] = useState<string>("");

  useEffect(() => {
    if (!checkpointParam) return;
    // 切到 checkpoints 列表 + 选中 pending + 展开该条
    setActiveCategory("checkpoints");
    setCheckpointFilter("pending");
    setExpandedId(checkpointParam);
    // 滚动到目标卡片（延迟 200ms 等列表重渲染完成）
    const timer = setTimeout(() => {
      const el = document.getElementById(`checkpoint-${checkpointParam}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [checkpointParam]);

  // Proposals 状态
  const [proposals, setProposals] = useState<HarnessProposal[]>(initialProposals);
  const [proposalFilter, setProposalFilter] = useState<"all" | "pending" | "canary" | "approved" | "active" | "archived">("all");
  const [isProposalsLoading, setIsProposalsLoading] = useState(false);

  // Checkpoints 状态
  const [checkpoints, setCheckpoints] = useState<ApprovalCheckpoint[]>(initialCheckpoints);
  const [checkpointFilter, setCheckpointFilter] = useState<string>("pending");
  const [isCheckpointsLoading, setIsCheckpointsLoading] = useState(false);
  const [isDeciding, setIsDeciding] = useState<string | null>(null);
  const [hasFetchError, setHasFetchError] = useState(false);

  // 复制状态记录
  // 拒绝理由填写状态

  const { workspace } = useWorkspaceData();

  // 加载 Proposals
  const fetchProposals = useCallback((silent = false) => {
    if (!silent) setIsProposalsLoading(true);
    apiClient.getProposals()
      .then((data) => {
        setProposals((data.proposals || []) as HarnessProposal[]);
        setIsProposalsLoading(false);
      })
      .catch((err) => {
        // 网络层错误（dev 服务器重启 / Fast Refresh / 离线）在 silent 轮询时静默
        const isNetworkError =
          err instanceof TypeError &&
          (err.message.includes("Failed to fetch") ||
            err.message.includes("NetworkError") ||
            err.message.includes("Load failed"));
        if (isNetworkError && silent) {
          setIsProposalsLoading(false);
          return;
        }
        console.error("Failed to load proposals:", err);
        setIsProposalsLoading(false);
      });
  }, []);

  // 加载 Checkpoints
  const fetchCheckpoints = useCallback((status: string, silent = false) => {
    if (!silent) {
      setIsCheckpointsLoading(true);
      setHasFetchError(false);
    }
    fetchWithWorkspace(`/api/approvals?status=${status}&page=1&limit=50`)
      .then((res) => {
        if (!res.ok) throw new Error("加载任务拦截列表失败");
        return res.json();
      })
      .then((resData) => {
        setCheckpoints(resData.data?.checkpoints || []);
        setIsCheckpointsLoading(false);
      })
      .catch((err) => {
        // 识别网络层错误（dev 服务器重启 / Fast Refresh / 离线）：
        //   - TypeError: Failed to fetch  → 浏览器 fetch() 网络层失败
        //   - silent 轮询模式下静默处理，避免污染控制台和触发 Next.js 错误覆盖层
        const isNetworkError =
          err instanceof TypeError &&
          (err.message.includes("Failed to fetch") ||
            err.message.includes("NetworkError") ||
            err.message.includes("Load failed"));
        if (isNetworkError && silent) {
          setIsCheckpointsLoading(false);
          return;
        }
        console.error("Failed to load checkpoints:", err);
        setIsCheckpointsLoading(false);
        if (!silent) setHasFetchError(true);
      });
  }, []);

  // 30秒轮询更新
  useEffect(() => {
    const pollTimer = setInterval(() => {
      if (activeCategory === "proposals") {
        fetchProposals(true);
      } else {
        fetchCheckpoints(checkpointFilter, true);
      }
    }, 30000);
    return () => clearInterval(pollTimer);
  }, [activeCategory, checkpointFilter, fetchProposals, fetchCheckpoints]);

  // 客户端倒计时逻辑
  useEffect(() => {
    const timer = setInterval(() => {
      // R3：startTransition 标记 setCheckpoints 为非紧急更新，
      // 避免每秒整树 re-render 阻塞用户在 textarea 输入审批评论。
      // React 19 自动让出主线程给用户交互。
      startTransition(() => {
        setCheckpoints((prevList) =>
          prevList.map((cp) => {
            if (cp.status === "pending" && cp.remainingMs > 0) {
              const nextRemaining = cp.remainingMs - 1000;
              return {
                ...cp,
                remainingMs: Math.max(0, nextRemaining),
                status: nextRemaining <= 0 ? "expired" : cp.status,
              };
            }
            return cp;
          })
        );
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // 二次确认弹框状态（v3.44.x L3 二次确认）
  const [pendingConfirm, setPendingConfirm] = useState<
    { id: string; decision: "approved" | "rejected" | "changes_requested"; comment: string } | null
  >(null);

  // ══ 2026-10-17 审批流简化：分级 + 次要级批量批准 ══════════════════════
  // 分级（重要/次要）纯函数单一事实源；批量仅限 standard 级 pending（服务端同门禁）
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [batchRunning, setBatchRunning] = useState(false);

  /** 当前列表（含 taskId 深链过滤） */
  const visibleCheckpoints = taskIdParam
    ? checkpoints.filter((cp) => cp.taskId === taskIdParam)
    : checkpoints;
  const criticalCheckpoints = visibleCheckpoints.filter(
    (cp) => classifyCheckpoint(cp) === "critical-gate",
  );
  const standardCheckpoints = visibleCheckpoints.filter(
    (cp) => classifyCheckpoint(cp) === "standard",
  );
  /** 次要级 pending（批量可选范围） */
  const standardPendingIds = standardCheckpoints
    .filter((cp) => cp.status === "pending")
    .map((cp) => cp.checkpointId);

  const toggleBatchSelect = (checkpointId: string) => {
    setBatchSelected((prev) => {
      const next = new Set(prev);
      if (next.has(checkpointId)) next.delete(checkpointId);
      else next.add(checkpointId);
      return next;
    });
  };

  /**
   * 批量批准次要级 pending：前端只放行 standard + pending，
   * 服务端 /api/approvals/batch-decide 再逐条校验分级与状态（双保险）。
   */
  const handleBatchApprove = async (ids: string[]) => {
    if (ids.length === 0 || batchRunning) return;
    const confirmed = window.confirm(
      `批量批准 ${ids.length} 项次要审批？\n\n` +
      `仅包含 medium/low 配置类工单；每项独立走审批状态机并写入审计。\n` +
      `高危/重要级审批不在此通道，需单条处理。`,
    );
    if (!confirmed) return;
    setBatchRunning(true);
    const toastId = toast.loading(`正在批量批准 ${ids.length} 项次要审批…`);
    try {
      const result = await apiClient.batchDecideApprovals(ids, "approved", true);
      const okCount = result.results.filter((r: { ok: boolean }) => r.ok).length;
      const failCount = result.results.length - okCount;
      if (failCount === 0) {
        toast.success(`已批量批准 ${okCount} 项次要审批`, { id: toastId });
      } else {
        toast.warning(`批量批准完成：${okCount} 成功 / ${failCount} 失败（可刷新后单条处理）`, { id: toastId, duration: 8000 });
      }
      setBatchSelected(new Set());
      queryClient.invalidateQueries({ queryKey: ["agent"] });
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
      fetchCheckpoints(checkpointFilter, true);
    } catch (err) {
      toast.error(err instanceof Error ? `批量批准失败：${err.message}` : "批量批准失败", { id: toastId });
    } finally {
      setBatchRunning(false);
    }
  };
  // ═════════════════════════════════════════════════════════════════════

  // 决策审批接口对接与乐观更新
  const handleDecideCheckpoint = async (id: string, decision: "approved" | "rejected" | "changes_requested", comment?: string, confirm = false) => {
    // v3.44.x L4_FORBIDDEN 复盘修复 ❷：L4 前置拦截(参考 approvals-detail-client.tsx:137-148)
    // —— L4 动作绝对禁止自动审批(AGENTS.md §4.7),审批通道亦不得放行。
    //    不调用 API,直接 toast 友好提示,避免后端 403 + 不友好错误链路。
    if (!confirm) {
      const target = checkpoints.find((cp) => cp.checkpointId === id || cp.id === id);
      const autoLevel = target?.automationLevel;
      if (autoLevel === "L4") {
        toast.error("L4 操作绝对禁止自动执行，须由人工在源业务系统发起", {
          description: "依据 AGENTS.md §4.7，L4 动作审批通道亦不得放行",
          duration: 8000,
        });
        return;
      }
    }

    // P2-2-4 修复：critical 级别 checkpoint 增加前端二次确认（防误点）
    // 后端 L3 校验仍保留（ConfirmationRequiredError），前端确认仅用于提升 UX
    if (!confirm) {
      const target = checkpoints.find((cp) => cp.checkpointId === id || cp.id === id);
      const riskLevel = target?.riskLevel;
      if (riskLevel === "critical") {
        const actionLabel = decision === "approved" ? "批准" : decision === "changes_requested" ? "要求修改" : "拒绝";
        const confirmed = window.confirm(
          `⚠️ 高危操作确认\n\n` +
          `该审批为 critical 级别，${actionLabel}后不可撤销。\n` +
          `操作：${actionLabel}\n` +
          `Checkpoint：${id}\n\n` +
          `请确认是否继续？`
        );
        if (!confirmed) return;
      }
    }

    setIsDeciding(id);
    const toastId = toast.loading(confirm ? "正在执行二次确认..." : "正在提交审批决策...");

    const originalCheckpoints = [...checkpoints];

    // 乐观更新状态（兼容服务端初次注入的 cuid 行与 API 刷新后的 acp 行）
    setCheckpoints((prev) =>
      prev.map((cp) => (cp.checkpointId === id || cp.id === id ? { ...cp, status: decision } : cp))
    );

    try {
      await apiClient.decideApprovalCheckpoint(id, decision, currentUser.id, comment ?? "", confirm);
      toast.success(
        decision === "approved"
          ? "批准成功！任务已恢复并进入放行链路"
          : decision === "changes_requested"
            ? "已退回修订：发布任务回到 DRAFT，待发起人修订后重新提交审核"
            : "已成功拒绝该高危拦截动作",
        { id: toastId }
      );
      setActiveRejectId(null);
      setRejectComment("");
      setActiveChangesId(null);
      setChangesComment("");

      // 审批即时反馈：服务端联动应用（connector 绑定/移除、memory policy 等）已随 decide
      // 同步落盘（approval.granted → *.applied 实测 <100ms），此处立即失效目标视图缓存，
      // 返回智能体详情/连接器页即刻可见，无需手动刷新（须放在回跳 return 之前）
      queryClient.invalidateQueries({ queryKey: ["agent"] });
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });

      // v3.44.10-dev 上线闭环 + 2026-10-17 通用回流：批准后回跳来源页
      // 优先级：connector 自动激活链路（保持既有闭环）> returnTo 通用回流 > 停留刷新
      const safeReturn = sanitizeReturnTo(returnToParam);
      if (decision === "approved" && checkpointParam) {
        // 找到原始 checkpoint，从 inputSnapshot 提取 connectorId
        const target = checkpoints.find((cp) => cp.checkpointId === id || cp.id === id);
        const connectorId = target?.connectorId
          || (typeof target?.inputSnapshot?.connectorId === "string" ? target?.inputSnapshot?.connectorId : null)
          || null;
        if (connectorId) {
          toast.success(`已批准，正在激活「${connectorId}」…`);
          router.push(`/brain/connectors?approved=${encodeURIComponent(checkpointParam)}&connector=${encodeURIComponent(connectorId)}`);
          return;
        }
      }
      // 通用回流：深链带来的 returnTo（批准/拒绝均回流，changes_requested 留在审批中心处理上下文）
      if (safeReturn && (decision === "approved" || decision === "rejected")) {
        router.push(safeReturn);
        return;
      }

      fetchCheckpoints(checkpointFilter, true);
    } catch (err) {
      setCheckpoints(originalCheckpoints);
      // L3 二次确认：抛 ConfirmationRequiredError → 弹确认框 → 用户确认后以 confirm=true 重发
      if (err instanceof ConfirmationRequiredError && !confirm) {
        setPendingConfirm({ id, decision, comment: comment ?? "" });
        toast.dismiss(toastId);
        return;
      }
      // v3.44.x L4_FORBIDDEN 复盘修复 ❸：识别后端 errorCode,显示友好提示(参考 chat/page-client.tsx:617)
      // —— 经 L4 前置拦截后,理论上不会再触发 L4_FORBIDDEN;此处保留作为兜底防御
      // errorCode 由 apiFetch 挂在抛出的 ApiFetchError 上（结构化断言，非 any）
      const errorCode = err instanceof Error && "errorCode" in err ? (err as Error & { errorCode?: string }).errorCode : null;
      const message = err instanceof Error ? err.message : "未知错误";
      // L4_FORBIDDEN 兜底:即使前置拦截漏过,后端拒绝时也显示友好提示而非原始错误码
      if (errorCode === "L4_FORBIDDEN") {
        toast.error("L4 操作绝对禁止自动执行，须由人工在源业务系统发起", {
          id: toastId,
          description: "依据 AGENTS.md §4.7，L4 动作审批通道亦不得放行",
          duration: 8000,
        });
        return;
      }
      // v3.44.x P1-4.4：服务端已切到 expired / cancelled 时，客户端缓存可能滞后；
      // 检测「过期 / 已超时 / 已决定 / cancelled」等终态消息，主动给出「立即刷新」按钮。
      const isTerminal =
        /超时|过期|已超时|已决定|已审批|已拒绝|cancelled|expired/i.test(message);
      toast.error(
        isTerminal
          ? `该审批已过期或已被处理，请刷新列表查看最新状态：${message}`
          : `决策提交失败: ${message}`,
        {
          id: toastId,
          // 客户端缓存与服务端过期窗口偏差修复：提供一键刷新入口
          action: isTerminal
            ? {
                label: "立即刷新",
                onClick: () => fetchCheckpoints(checkpointFilter, true),
              }
            : undefined,
          duration: 8000,
        }
      );
    } finally {
      setIsDeciding(null);
    }
  };

  const handleCopyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(`${label}-${text}`);
    toast.success("已复制到剪贴板");
    setTimeout(() => setCopiedId(null), 2000);
  };

  const formatCountdown = (ms: number) => {
    if (ms <= 0) return "已超时";
    const totalSecs = Math.floor(ms / 1000);
    const hours = Math.floor(totalSecs / 3600);
    const minutes = Math.floor((totalSecs % 3600) / 60);
    const seconds = totalSecs % 60;
    return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  };

  const filteredProposals = proposals.filter((p) => {
    switch (proposalFilter) {
      case "all":
        return true;
      case "pending":
        return p.status === "draft" || p.status === "pending";
      case "canary":
        return p.status === "canary";
      case "approved":
        return p.status === "approved";
      case "active":
        return p.status === "active";
      case "archived":
        return p.status === "rejected" || p.status === "rolled-back" || p.status === "deprecated";
      default:
        return true;
    }
  });

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <PageHeader 
            title="审批中心" 
            description="系统升级提案与运行时高危任务拦截决策面板"
          />
          <div className="self-start md:self-auto flex items-center gap-2.5">
            {workspace && (
              <div className="flex items-center gap-2.5 bg-card/60 border border-border/60 rounded-lg px-4 py-2 text-xs font-semibold text-foreground backdrop-blur-sm ">
                <Shield className="size-4 text-primary animate-pulse" />
                <span>自动授权最高等级：</span>
                <span className="bg-primary/10 text-primary border border-primary/20 px-2 py-0.5 rounded text-[10px] font-bold">
                  {workspace.automationLevel || "L2"}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* 分类 Tabs ── v3.00.07-beta 视觉解耦：为两个面板各自加独立徽章，让数据源清晰可辨 */}
        <div className="flex gap-6 border-b border-border/60 pb-1 text-sm font-semibold">
          <button
            onClick={() => setActiveCategory("proposals")}
            className={cn(
              "pb-2.5 border-b-2 px-1 transition-all flex items-center gap-1.5",
              activeCategory === "proposals"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            Harness 升级提案
            {(() => {
              // "需要关注" = 待审批 + 灰度中（不算已批准/已归档/历史）
              const attention = proposals.filter(p => p.status === "draft" || p.status === "pending" || p.status === "canary").length;
              return attention > 0 ? (
                <span className="inline-flex items-center justify-center size-5 rounded-full bg-info/15 text-info text-xs font-bold">
                  {attention}
                </span>
              ) : null;
            })()}
          </button>
          <button
            onClick={() => setActiveCategory("checkpoints")}
            className={cn(
              "pb-2.5 border-b-2 px-1 transition-all flex items-center gap-1.5",
              activeCategory === "checkpoints"
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            任务拦截审批 (L3/L4)
            {checkpoints.filter(c => c.status === "pending").length > 0 && (
              <span className="inline-flex items-center justify-center size-5 rounded-full bg-danger/20 text-danger text-xs font-bold animate-pulse">
                {checkpoints.filter(c => c.status === "pending").length}
              </span>
            )}
          </button>
        </div>

        {/* Harness 升级提案面板 */}
        {activeCategory === "proposals" ? (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
              <button
                onClick={() => setProposalFilter("all")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "all"
                    ? "bg-primary text-primary-foreground "
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                全部 ({proposals.length})
              </button>
              <button
                onClick={() => setProposalFilter("pending")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "pending"
                    ? "bg-warning/20 text-warning border border-warning/30"
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                待审批 ({proposals.filter(p => p.status === "draft" || p.status === "pending").length})
              </button>
              <button
                onClick={() => setProposalFilter("canary")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "canary"
                    ? "bg-info/20 text-info border border-info/30"
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                灰度中 ({proposals.filter(p => p.status === "canary").length})
              </button>
              <button
                onClick={() => setProposalFilter("approved")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "approved"
                    ? "bg-info/15 text-info border border-info/20"
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                已批准 ({proposals.filter(p => p.status === "approved").length})
              </button>
              <button
                onClick={() => setProposalFilter("active")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "active"
                    ? "bg-success/20 text-success border border-success/30"
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                已激活 ({proposals.filter(p => p.status === "active").length})
              </button>
              <button
                onClick={() => setProposalFilter("archived")}
                className={cn(
                  "px-4 py-1.5 rounded-lg text-xs font-medium transition-all",
                  proposalFilter === "archived"
                    ? "bg-accent text-foreground border border-border"
                    : "text-muted-foreground hover:bg-accent/40"
                )}
              >
                已归档 ({proposals.filter(p => p.status === "rejected" || p.status === "rolled-back" || p.status === "deprecated").length})
              </button>
            </div>

            {isProposalsLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-44 bg-accent/30 rounded-lg animate-pulse border border-border/40" />
                ))}
              </div>
            ) : filteredProposals.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded-lg bg-card/10 text-center">
                <ClipboardCheck className="size-10 text-muted-foreground opacity-50 mb-3" />
                <h3 className="text-sm font-semibold text-foreground">
                  {proposalFilter === "all" ? "暂无任何提案" :
                   proposalFilter === "pending" ? "暂无待审批提案" :
                   proposalFilter === "canary" ? "暂无灰度中提案" :
                   proposalFilter === "approved" ? "暂无已批准提案" :
                   proposalFilter === "active" ? "暂无已激活提案" :
                   "暂无可归档的提案"}
                </h3>
                <p className="text-xs text-muted-foreground mt-1">
                  {proposalFilter === "approved"
                    ? "已批准提案需要手动点击「启动 Canary」进入灰度观察期"
                    : "当前工作区所有智能体边界与配置运行状况良好"}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredProposals.map((proposal) => {
                  // ── v3.00.07-beta 修复：8 个 status 全部映射文案，消灭 fallthrough 错位
                  const badgeByStatus: Record<string, { label: string; className: string }> = {
                    draft:        { label: "待审批 (Draft)",   className: "bg-warning/10 text-warning border-warning/20" },
                    pending:      { label: "待审批 (Pending)", className: "bg-warning/10 text-warning border-warning/20" },
                    approved:     { label: "已批准",            className: "bg-info/10 text-info border-info/20" },
                    canary:       { label: "灰度中 (Canary)",   className: "bg-info/10 text-info border-info/20 animate-pulse" },
                    active:       { label: "已激活",            className: "bg-success/10 text-success border-success/20" },
                    rejected:     { label: "已拒绝",            className: "bg-danger/10 text-danger border-danger/20" },
                    "rolled-back":{ label: "已回滚",            className: "bg-danger/10 text-danger border-danger/20" },
                    deprecated:   { label: "已弃用",            className: "bg-accent text-hint border-border" },
                  };
                  const statusBadge = badgeByStatus[proposal.status] ?? { label: proposal.status, className: "bg-accent text-hint border-border" };
                  return (
                    <div
                      key={proposal.id}
                      className={cn(
                        "bg-card border border-border rounded-lg p-5 overflow-hidden",
                        "hover:border-primary/30 hover: transition-all duration-200",
                        "flex flex-col justify-between space-y-4"
                      )}
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-mono font-bold text-muted-foreground">
                            {proposal.proposalId}
                          </span>
                          <span className={cn(
                            "text-[10px] px-2 py-0.5 rounded-full font-semibold border",
                            statusBadge.className
                          )}>
                            {statusBadge.label}
                          </span>
                        </div>

                        <div>
                          <h4 className="text-foreground text-sm font-semibold line-clamp-1 break-words">
                            {proposal.problemStatement}
                          </h4>
                          <p className="text-muted-foreground text-xs mt-1 line-clamp-2 break-words">
                            {proposal.proposedChange?.description || "暂无描述"}
                          </p>
                        </div>

                        <div className="grid grid-cols-2 gap-2 bg-accent/20 rounded-lg p-2.5 text-[10px]">
                          <div className="min-w-0">
                            <span className="text-hint">升级组件：</span>
                            <span className="text-foreground font-medium break-words">{proposal.proposedChange?.targetComponent}</span>
                          </div>
                          <div className="min-w-0">
                            <span className="text-hint">授权等级：</span>
                            <span className="text-foreground font-medium">{proposal.proposedChange?.automationLevel || "L2"}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-border/40 pt-3">
                        <div className="flex items-center gap-1 text-[10px] text-hint">
                          <Clock className="size-3" />
                          <span>{new Date(proposal.createdAt).toLocaleDateString()}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {/* v3.00.07-beta 数据链补完：approved 状态提供「启动 Canary」按钮
                           *  修复前：approved proposal 卡在 approved 永远无法进入 canary 观察期
                           *  修复后：调 POST /api/harness/proposals/[id]/canary → status=canary */}
                          {proposal.status === "approved" && (
                            <button
                              type="button"
                              onClick={async () => {
                                const tid = toast.loading("正在启动 Canary 观察期...");
                                try {
                                  await apiClient.startProposalCanary(proposal.id);
                                  toast.success("Canary 已启动，提案进入灰度观察期", { id: tid });
                                  // 刷新列表，把这条 approved 卡片从「已批准」移到「灰度中」
                                  fetchProposals(true);
                                } catch (err) {
                                  toast.error(`Canary 启动失败: ${err instanceof Error ? err.message : "未知错误"}`, { id: tid });
                                }
                              }}
                              className="bg-info/10 hover:bg-info/20 border border-info/30 text-info rounded-lg px-2.5 py-1 text-[11px] font-semibold flex items-center gap-1 transition-colors"
                              title="启动 Canary 灰度观察期"
                            >
                              <Activity className="size-3" />
                              启动 Canary
                            </button>
                          )}
                          <Link
                            href={`/approvals/${proposal.id}`}
                            className="text-primary hover:text-primary/80 text-xs font-semibold flex items-center gap-1 group"
                          >
                            去处理 <ArrowRight className="size-3 group-hover:translate-x-0.5 transition-transform" />
                          </Link>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            {/* 任务拦截审批列表筛选 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { value: "pending", label: "待审批" },
                  { value: "approved", label: "已批准" },
                  { value: "rejected", label: "已拒绝" },
                  { value: "expired", label: "已过期" },
                  { value: "all", label: "全部" }
                ].map((t) => (
                  <button
                    key={t.value}
                    onClick={() => {
                      setCheckpointFilter(t.value);
                      fetchCheckpoints(t.value);
                    }}
                    className={cn(
                      "px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all border border-transparent",
                      checkpointFilter === t.value
                        ? "bg-primary text-primary-foreground  font-semibold"
                        : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                    )}
                  >
                    {t.label} 
                    {t.value === "pending" && checkpoints.filter(c => c.status === "pending").length > 0 && (
                      <span className="ml-1 bg-danger/20 text-danger text-[10px] px-1.5 py-0.5 rounded-full font-bold">
                        {checkpoints.filter(c => c.status === "pending").length}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <button
                onClick={() => fetchCheckpoints(checkpointFilter)}
                className="text-muted-foreground hover:text-foreground p-1.5 rounded-lg hover:bg-accent/30 transition-all flex items-center gap-1 text-xs"
                title="手动刷新"
              >
                <RefreshCw className="size-3.5" /> 刷新
              </button>
            </div>

            {/* 2026-10-17：taskId 深链过滤提示（项目看板卡片入口），可一键清除 */}
            {taskIdParam && (
              <div className="flex items-center gap-2 rounded-lg border border-brand/20 bg-brand/5 px-3 py-2 mt-3">
                <span className="text-[11px] text-brand truncate">
                  按工作流任务过滤中：{taskIdParam}
                </span>
                <button
                  type="button"
                  onClick={() => router.replace("/approvals")}
                  className="ml-auto text-[11px] text-muted-foreground hover:text-foreground shrink-0"
                >
                  清除过滤
                </button>
              </div>
            )}

            {/* Checkpoints 内容区域 */}
            {isCheckpointsLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[1, 2].map((i) => (
                  <div key={i} className="h-44 bg-accent/30 rounded-lg animate-pulse border border-border/40" />
                ))}
              </div>
            ) : hasFetchError ? (
              <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded-lg bg-card/10 text-center">
                <AlertCircle className="size-10 text-danger opacity-80 mb-3" />
                <h3 className="text-sm font-semibold text-foreground">数据加载失败</h3>
                <p className="text-xs text-muted-foreground mt-1 mb-4">网络请求或接口调用时遇到异常，请重试</p>
                <button
                  onClick={() => fetchCheckpoints(checkpointFilter)}
                  className="bg-primary hover:bg-primary/95 text-primary-foreground text-xs font-semibold px-4 py-2 rounded-md transition-all  flex items-center gap-1.5"
                >
                  <RefreshCw className="size-3.5" /> 点击重试
                </button>
              </div>
            ) : visibleCheckpoints.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-12 border border-dashed border-border rounded-lg bg-card/10 text-center">
                <ClipboardCheck className="size-10 text-muted-foreground opacity-50 mb-3" />
                <h3 className="text-sm font-semibold text-foreground">
                  {checkpointFilter === "pending" ? "暂无待审批项目" : 
                   checkpointFilter === "approved" ? "暂无已批准记录" :
                   checkpointFilter === "rejected" ? "暂无已拒绝记录" :
                   checkpointFilter === "expired" ? "暂无超时过期记录" : "暂无任何拦截记录"}
                </h3>
                <p className="text-xs text-muted-foreground mt-1">运行时未在此过滤条件下检测到需要介入的高危拦截动作</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4">
                {/* 2026-10-17 分级分组：重要审批（高危/L4/治理提案）置顶单条处理，
                    次要审批（medium/low 配置类）支持勾选批量批准 */}
                {[...criticalCheckpoints, ...standardCheckpoints].map((cp, groupIndex) => {
                  const isPending = cp.status === "pending";
                  const isExpired = cp.status === "expired";
                  const isApproved = cp.status === "approved";
                  const isRejected = cp.status === "rejected";
                  const isChangesRequested = cp.status === "changes_requested";
                  // M4：发布审核工单（buildPublishCheckpointId 前缀），决策语义与自审隔离均按发布审核规则展示
                  const isPublishReview = cp.checkpointId.startsWith("acp-publish-");
                  const isUrgent = cp.remainingMs < 7200000;

                  // 深链定位修复：expandedId 统一按 checkpointId 匹配（与 ?checkpoint= 参数同源）
                  const isExpanded = expandedId === cp.checkpointId;
                  // 分组头：重要组首项 / 次要组首项时渲染分隔行（次要组头带批量工具条）
                  const tier = classifyCheckpoint(cp);
                  const showCriticalHeader = groupIndex === 0 && tier === "critical-gate";
                  const showStandardHeader =
                    tier === "standard" && groupIndex === criticalCheckpoints.length;

                  // 角色过滤决策机制（统一转换为大写比较，防止大小写不一致）
                  const userRole = currentUser.role.toUpperCase();
                  const isUserViewer = userRole === "VIEWER";
                  const isUserAdmin = userRole === "ADMIN" || userRole === "OWNER";
                  const isMyRequest = cp.requestedBy === currentUser.id || cp.requestedBy === currentUser.email;

                  return (
                    <Fragment key={cp.checkpointId}>
                    {showCriticalHeader && (
                      <div className="flex flex-wrap items-center gap-2 border-b border-danger/25 pb-2">
                        <ShieldAlert className="size-4 text-danger shrink-0" />
                        <span className="text-xs font-bold text-danger">重要审批 · 单条处理</span>
                        <span className="text-[10px] text-muted-foreground">高危 / L4 / 治理提案 —— 保持强制审批与二次确认，不可批量</span>
                        <span className="ml-auto text-[10px] text-muted-foreground shrink-0">{criticalCheckpoints.length} 项</span>
                      </div>
                    )}
                    {showStandardHeader && (
                      <div className="border-b border-border pb-2 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <ListChecks className="size-4 text-primary shrink-0" />
                          <span className="text-xs font-bold text-foreground">次要审批 · 可批量</span>
                          <span className="text-[10px] text-muted-foreground">medium/low 配置类工单，逐项独立走审批状态机与审计</span>
                          <span className="ml-auto text-[10px] text-muted-foreground shrink-0">
                            {standardPendingIds.length} 项待批 / 共 {standardCheckpoints.length} 项
                          </span>
                        </div>
                        {standardPendingIds.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setBatchSelected((prev) =>
                                  prev.size === standardPendingIds.length
                                    ? new Set()
                                    : new Set(standardPendingIds),
                                )
                              }
                              className="text-[11px] text-muted-foreground hover:text-foreground px-2 py-1 rounded-md hover:bg-accent/40 transition-colors"
                            >
                              {batchSelected.size === standardPendingIds.length && batchSelected.size > 0
                                ? "清除全选"
                                : "全选待批"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBatchApprove([...batchSelected])}
                              disabled={batchSelected.size === 0 || batchRunning}
                              className="text-[11px] font-semibold bg-primary text-primary-foreground rounded-md px-3 py-1.5 hover:bg-primary/90 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
                            >
                              {batchRunning ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
                              批准所选（{batchSelected.size}）
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBatchApprove(standardPendingIds)}
                              disabled={batchRunning}
                              className="text-[11px] font-medium border border-border text-foreground rounded-md px-3 py-1.5 hover:border-primary/40 transition-colors disabled:opacity-50"
                            >
                              一键批准全部（{standardPendingIds.length}）
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <div
                      id={`checkpoint-${cp.checkpointId}`}
                      className={cn(
                        "bg-card border border-border rounded-lg p-5 overflow-hidden",
                        "hover:border-primary/20 transition-all flex flex-col justify-between space-y-4",
                        isPending && isUrgent && "border-danger/30 hover:border-danger/50"
                      )}
                    >
                      <div className="space-y-4 min-w-0">
                      {/* 顶部标题与 Badges */}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          {/* 次要级 pending：批量勾选（点击不触发卡片交互） */}
                          {tier === "standard" && isPending && (
                            <input
                              type="checkbox"
                              checked={batchSelected.has(cp.checkpointId)}
                              onChange={() => toggleBatchSelect(cp.checkpointId)}
                              className="size-4 shrink-0 accent-primary cursor-pointer"
                              title="勾选加入批量批准"
                            />
                          )}
                          <span className="text-xs font-mono font-bold text-muted-foreground select-all break-all">
                            {cp.checkpointId}
                          </span>
                            {isPending && (
                              <div className={cn(
                                "flex items-center gap-1.5 px-2 py-0.5 rounded-lg border text-[11px] font-semibold",
                                isUrgent 
                                  ? "bg-danger/10 text-danger border-danger/20 animate-pulse font-bold" 
                                  : "bg-accent/40 text-muted-foreground border-border"
                              )}>
                                <Clock className="size-3" />
                                <span className={cn(isUrgent && "text-destructive")}>{formatCountdown(cp.remainingMs)}</span>
                              </div>
                            )}
                          </div>
                          
                          <div className="flex items-center gap-2">
                            <span className={cn(
                              "text-[10px] px-2.5 py-0.5 rounded-full font-bold border tracking-wider",
                              cp.riskLevel === "high" || cp.riskLevel === "critical"
                                ? "bg-danger/10 text-danger border-danger/20" 
                                : cp.riskLevel === "medium" 
                                  ? "bg-warning/10 text-warning border-warning/20" 
                                  : "bg-success/10 text-success border-success/20"
                            )}>
                              {cp.riskLevel === "high" || cp.riskLevel === "critical" ? "HIGH" : cp.riskLevel === "medium" ? "MEDIUM" : "LOW"}
                            </span>

                            <span className="bg-primary/10 text-primary border border-primary/20 text-[10px] px-2 py-0.5 rounded-full font-bold">
                              {cp.automationLevel}
                            </span>

                            <span className={cn(
                              "text-[10px] px-2.5 py-0.5 rounded-full font-bold border uppercase",
                              isApproved ? "bg-success/15 text-success border-success/30" :
                              isRejected ? "bg-danger/15 text-danger border-danger/30" :
                              isChangesRequested ? "bg-warning/15 text-warning border-warning/30" :
                              isExpired ? "bg-accent text-hint border-border" :
                              "bg-warning/15 text-warning border-warning/30"
                            )}>
                              {isApproved ? "已批准" : isRejected ? "已拒绝" : isChangesRequested ? "要求修改" : isExpired ? "已过期" : "待处理"}
                            </span>
                          </div>
                        </div>

                        {/* 拦截说明 */}
                        <div className="flex items-start justify-between gap-4 min-w-0">
                          <div className="space-y-1 flex-1 min-w-0">
                            <div className="text-foreground text-sm font-semibold flex items-center gap-1.5">
                              <span className="bg-foreground/5 border border-border px-2 py-0.5 rounded text-xs text-muted-foreground font-mono break-all">
                                {cp.actionType}
                              </span>
                            </div>
                            <p className="text-muted-foreground text-xs mt-1 leading-relaxed break-all">
                              {cp.actionSummary}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 text-xs bg-accent/20 px-3 py-1.5 rounded-lg border border-border/40 select-all shrink-0">
                            <User className="size-3.5 text-hint" />
                            <span className="text-foreground font-medium font-mono text-[11px] break-all">
                              {cp.requestedBy}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 操作栏 & 详情折叠 */}
                      <div className="border-t border-border/40 pt-3">
                        <div className="flex items-center justify-between flex-wrap gap-3">
                          <button
                            onClick={() => setExpandedId(isExpanded ? null : cp.checkpointId)}
                            className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1.5 p-1 rounded-lg transition-colors"
                          >
                            {isExpanded ? (
                              <>收起详情 <ChevronUp className="size-3.5" /></>
                            ) : (
                              <>展开详情 <ChevronDown className="size-3.5" /></>
                            )}
                          </button>

                          {/* 角色与所有权过滤器加固 (AGENTS.md §3.5 & §6) */}
                          {isPending && (
                            <div className="flex items-center gap-2">
                              {isUserViewer ? (
                                <span className="text-[10px] text-hint flex items-center gap-1 bg-accent/20 px-2.5 py-1 rounded-lg border border-border/40 font-medium">
                                  <Shield className="size-3" /> 只读成员无权审批
                                </span>
                              ) : isUserAdmin ? (
                                isPublishReview && isMyRequest ? (
                                  <span className="text-[10px] text-hint flex items-center gap-1 bg-accent/20 px-2.5 py-1 rounded-lg border border-border/40 font-medium">
                                    <Shield className="size-3" /> 发布审核须由他人审批（不可自审）
                                  </span>
                                ) : (
                                  <>
                                    {isPublishReview && (
                                      <button
                                        type="button"
                                        disabled={isDeciding !== null}
                                        onClick={() => {
                                          setActiveChangesId(activeChangesId === cp.id ? null : cp.id);
                                          setChangesComment("");
                                        }}
                                        className={cn(
                                          "bg-card hover:bg-accent border border-border text-foreground hover:text-warning rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]",
                                          activeChangesId === cp.id && "border-warning text-warning bg-warning/5"
                                        )}
                                      >
                                        <Undo2 className="size-3.5" /> 要求修改
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isDeciding !== null}
                                      onClick={() => {
                                        setActiveRejectId(activeRejectId === cp.id ? null : cp.id);
                                        setRejectComment("");
                                      }}
                                      className={cn(
                                        "bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]",
                                        activeRejectId === cp.id && "border-danger text-danger bg-danger/5"
                                      )}
                                    >
                                      <XCircle className="size-3.5" /> {isPublishReview ? "撤销发布" : "拒绝执行"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isDeciding !== null}
                                      onClick={() => handleDecideCheckpoint(cp.id, "approved")}
                                      className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors  disabled:opacity-50 min-h-[32px]"
                                    >
                                      {isDeciding === cp.id ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <CheckCircle2 className="size-3.5" />
                                      )}
                                      {isPublishReview ? "批准发布" : "批准放行"}
                                    </button>
                                  </>
                                )
                              ) : cp.proposalId ? (
                                <span className="text-[10px] text-hint flex items-center gap-1 bg-accent/20 px-2.5 py-1 rounded-lg border border-border/40 font-medium">
                                  <Shield className="size-3" /> 仅管理员可审批进化提案
                                </span>
                              ) : isPublishReview ? (
                                <span className="text-[10px] text-hint flex items-center gap-1 bg-accent/20 px-2.5 py-1 rounded-lg border border-border/40 font-medium">
                                  <Shield className="size-3" /> {isMyRequest ? "发布审核须由他人审批（不可自审）" : "发布审核仅管理员可审批"}
                                </span>
                              ) : isMyRequest ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isDeciding !== null}
                                    onClick={() => {
                                      setActiveRejectId(activeRejectId === cp.id ? null : cp.id);
                                      setRejectComment("");
                                    }}
                                    className={cn(
                                      "bg-card hover:bg-accent border border-border text-foreground hover:text-danger rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 min-h-[32px]",
                                      activeRejectId === cp.id && "border-danger text-danger bg-danger/5"
                                    )}
                                  >
                                    <XCircle className="size-3.5" /> 拒绝执行
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeciding !== null}
                                    onClick={() => handleDecideCheckpoint(cp.id, "approved")}
                                    className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-md px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 transition-colors  disabled:opacity-50 min-h-[32px]"
                                  >
                                    {isDeciding === cp.id ? (
                                      <Loader2 className="size-3.5 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="size-3.5" />
                                    )}
                                    批准放行
                                  </button>
                                </>
                              ) : (
                                <span className="text-[10px] text-hint flex items-center gap-1 bg-accent/20 px-2.5 py-1 rounded-lg border border-border/40 font-medium">
                                  <Shield className="size-3" /> 无法审批其他人提交的工单
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* 拒绝理由输入 */}
                        {activeRejectId === cp.id && (
                          <div className="mt-4 bg-danger/5 border border-danger/20 rounded-lg p-4 space-y-3">
                            <div className="flex justify-between items-center">
                              <span className="text-xs font-bold text-danger">拒绝动作备注 (必填)</span>
                              <span className="text-[10px] text-hint">提供该高危操作被拒绝的中止缘由</span>
                            </div>
                            <textarea
                              rows={3}
                              value={rejectComment}
                              onChange={(e) => setRejectComment(e.target.value)}
                              placeholder="请输入拒绝理由，例如：'检测到异常参数投放，取消该批量邮件发送。'..."
                              className="w-full bg-card border border-border focus:border-danger rounded-lg p-3 text-xs text-foreground placeholder:text-muted-foreground outline-none resize-none"
                            />
                            <div className="flex justify-end gap-2 text-xs">
                              <button
                                onClick={() => {
                                  setActiveRejectId(null);
                                  setRejectComment("");
                                }}
                                className="bg-card hover:bg-accent border border-border text-foreground px-3.5 py-1.5 rounded-lg font-medium transition-colors"
                              >
                                取消
                              </button>
                              <button
                                disabled={!rejectComment.trim() || isDeciding !== null}
                                onClick={() => handleDecideCheckpoint(cp.id, "rejected", rejectComment)}
                                className="bg-danger hover:bg-danger/90 text-destructive-foreground px-4 py-1.5 rounded-lg font-semibold transition-colors disabled:opacity-50"
                              >
                                确认拒绝
                              </button>
                            </div>
                          </div>
                        )}

                        {/* M4：发布审核"要求修改"理由输入（changes_requested → 发布任务退回 DRAFT） */}
                        {activeChangesId === cp.id && (
                          <div className="mt-4 bg-warning/5 border border-warning/20 rounded-lg p-4 space-y-3">
                            <div className="flex justify-between items-center">
                              <span className="text-xs font-bold text-warning">修改要求说明 (必填)</span>
                              <span className="text-[10px] text-hint">退回后发布任务回到 DRAFT，发起人修订后可重新提交审核</span>
                            </div>
                            <textarea
                              rows={3}
                              value={changesComment}
                              onChange={(e) => setChangesComment(e.target.value)}
                              placeholder="请输入需要修改的内容与原因，例如：'封面素材与脚本口径不一致，请替换后重新提交。'..."
                              className="w-full bg-card border border-border focus:border-warning rounded-lg p-3 text-xs text-foreground placeholder:text-muted-foreground outline-none resize-none"
                            />
                            <div className="flex justify-end gap-2 text-xs">
                              <button
                                onClick={() => {
                                  setActiveChangesId(null);
                                  setChangesComment("");
                                }}
                                className="bg-card hover:bg-accent border border-border text-foreground px-3.5 py-1.5 rounded-lg font-medium transition-colors"
                              >
                                取消
                              </button>
                              <button
                                disabled={!changesComment.trim() || isDeciding !== null}
                                onClick={() => handleDecideCheckpoint(cp.id, "changes_requested", changesComment)}
                                className="bg-warning hover:bg-warning/90 text-warning-foreground px-4 py-1.5 rounded-lg font-semibold transition-colors disabled:opacity-50"
                              >
                                确认退回
                              </button>
                            </div>
                          </div>
                        )}

                        {/* 详情 */}
                        {isExpanded && (
                          <div className="mt-4 bg-accent/10 border border-border/50 rounded-lg p-4 space-y-3.5 text-xs text-muted-foreground">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                              <div className="space-y-1.5 min-w-0">
                                <span className="text-hint">关联子任务 ID：</span>
                                <div className="flex items-center gap-1.5 bg-card px-2.5 py-1 rounded-lg border border-border/40 font-mono text-[11px] text-foreground max-w-full overflow-x-auto select-all">
                                  <span className="break-all">{cp.taskId || "N/A"}</span>
                                  {cp.taskId && (
                                    <button
                                      onClick={() => handleCopyText(cp.taskId!, "task")}
                                      className="hover:text-foreground hover:bg-accent/40 p-0.5 rounded transition-all shrink-0"
                                      title="复制"
                                    >
                                      {copiedId === `task-${cp.taskId}` ? (
                                        <Check className="size-3 text-success animate-scale" />
                                      ) : (
                                        <Copy className="size-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div className="space-y-1.5 min-w-0">
                                <span className="text-hint">工作流执行 ID：</span>
                                <div className="flex items-center gap-1.5 bg-card px-2.5 py-1 rounded-lg border border-border/40 font-mono text-[11px] text-foreground max-w-full overflow-x-auto select-all">
                                  <span className="break-all">{cp.workflowRunId || "N/A"}</span>
                                  {cp.workflowRunId && (
                                    <button 
                                      onClick={() => handleCopyText(cp.workflowRunId!, "workflow")}
                                      className="hover:text-foreground hover:bg-accent/40 p-0.5 rounded transition-all shrink-0"
                                      title="复制"
                                    >
                                      {copiedId === `workflow-${cp.workflowRunId}` ? (
                                        <Check className="size-3 text-success animate-scale" />
                                      ) : (
                                        <Copy className="size-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* C.11.2: 审批检查点治理/审计证据字段 */}
                            <div className="flex flex-wrap items-center gap-2 bg-card rounded-lg border border-border/40 p-2.5">
                              <span className="text-hint text-[11px]">治理证据：</span>
                              <PolicySnapshotVersion version={cp.policySnapshotVersion} />
                              <AuditTraceId traceId={cp.auditTraceId} />
                            </div>
                            {/* C.11.2: 统一证据字段汇总（AGENTS.md §8.1） */}
                            <EvidenceBadges
                              fields={{
                                automationLevel: cp.automationLevel,
                                riskLevel: cp.riskLevel,
                                approvalStatus: cp.status,
                                auditTraceId: cp.auditTraceId,
                              }}
                            />

                            {/* M4：发布前检查清单快照（三拦截机器执行结果，仅发布审核工单展示） */}
                            {cp.checklist && cp.checklist.length > 0 && (
                              <div className="space-y-1.5 bg-card rounded-lg border border-border/40 p-2.5">
                                <span className="text-hint text-[11px]">发布前检查清单：</span>
                                <div className="space-y-1">
                                  {cp.checklist.map((item) => (
                                    <div key={item.key} className="flex items-start gap-2 text-[11px]">
                                      {item.status === "passed" ? (
                                        <CheckCircle2 className="size-3.5 text-success shrink-0 mt-0.5" />
                                      ) : item.status === "failed" ? (
                                        <XCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
                                      ) : item.status === "skipped" ? (
                                        <AlertCircle className="size-3.5 text-hint shrink-0 mt-0.5" />
                                      ) : (
                                        <Clock className="size-3.5 text-warning shrink-0 mt-0.5" />
                                      )}
                                      <span className="text-foreground font-medium shrink-0">{item.label}</span>
                                      {item.detail && <span className="text-muted-foreground break-all">{item.detail}</span>}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* M4：发布审核工单关联发布任务跳转 */}
                            {isPublishReview && typeof cp.inputSnapshot?.publishTaskId === "string" && (
                              <div className="flex flex-wrap items-center gap-2 bg-card rounded-lg border border-border/40 p-2.5">
                                <span className="text-hint text-[11px]">关联发布任务：</span>
                                <Link
                                  href={`/growth/publishing?taskId=${encodeURIComponent(cp.inputSnapshot.publishTaskId)}`}
                                  className="text-primary hover:text-primary/80 font-mono text-[11px] font-semibold flex items-center gap-1 transition-colors hover:underline break-all"
                                >
                                  {cp.inputSnapshot.publishTaskId} <ExternalLink className="size-3 shrink-0" />
                                </Link>
                              </div>
                            )}

                            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 border-t border-border/30 pt-3 text-[11px]">
                              <div>
                                <span className="text-hint">失效时间：</span>
                                <span className="text-foreground font-medium">
                                  {new Date(cp.expiresAt).toLocaleString()}
                                </span>
                              </div>

                              {cp.proposalId && (
                                <Link 
                                  href={`/approvals/${cp.proposalId}`}
                                  className="text-primary hover:text-primary/80 font-semibold flex items-center gap-1 transition-colors hover:underline"
                                >
                                  查看关联进化提案详情 <ExternalLink className="size-3" />
                                </Link>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                    </Fragment>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* L3/L4 二次确认弹框（v3.44.x） */}
      <ConfirmRequiredDialog
        open={!!pendingConfirm}
        actionName={
          pendingConfirm?.decision === "rejected"
            ? "拒绝该高危拦截动作"
            : pendingConfirm?.decision === "changes_requested"
              ? "退回该发布审核工单"
              : "批准并恢复工作流"
        }
        riskHint={
          pendingConfirm?.decision === "rejected"
            ? "拒绝后将联动取消关联工作流，状态不可自动回滚。"
            : pendingConfirm?.decision === "changes_requested"
              ? "退回后发布任务将回到 DRAFT，待发起人修订后重新提交审核。"
              : "批准后任务将立即恢复执行，恢复动作无法撤销。"
        }
        onConfirm={async () => {
          if (!pendingConfirm) return;
          const { id, decision, comment } = pendingConfirm;
          setPendingConfirm(null);
          await handleDecideCheckpoint(id, decision, comment, true);
        }}
        onCancel={() => setPendingConfirm(null)}
      />
    </PageTransition>
  );
}
