/**
 * M11.2 #10.2：Skills 自学习草稿审批页面（§L.9 P0.3）
 *
 * 业务流程：
 * - Agent 执行工作流时若发现技能不足，会生成 LearnedSkillDraft（status=pending_review）
 * - 用户/管理员在「智慧大脑 → 自学习草稿」页面查看 + 批准/驳回
 * - approved 后 M12+ 工作流会自动升级到 Skill 资产库
 *
 * 治理对齐（AGENTS.md）：
 * - §2.1 Hermes 拥有 SkillBinding 策略权 — UI 端只读展示 + 批准/驳回
 * - §4.2 默认禁止高危自动修改 — approve/reject 必须经人工审批
 * - §6.5 审批检查点生命周期与 AuditLog 强关联（后端 approve 路由已实现）
 *
 * 前端认知路径（3 步决策闭环）：
 * - "说" → 用户点击"自学习草稿"
 * - "出" → 4 个数字徽章 + 卡片列表（按时间倒序）
 * - "用" → pending_review 状态卡片可批准/驳回
 *
 * @module apps/web
 */

"use client"

import { useEffect, useState, useCallback } from "react"
import { Sparkles, CheckCircle2, XCircle, AlertCircle, RefreshCw, Clock, User, Bot, Server, Loader2, ChevronDown, ShieldCheck, type LucideIcon } from "lucide-react"
import { useSession } from "next-auth/react"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { toast } from "sonner"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { useWorkspaceData } from "@/hooks/use-workspace"
import { isWritable, type WorkspaceRole } from "@/lib/workspace-roles"

interface SkillDraft {
  skillDraftId: string
  sourceSkillId: string
  sourceWorkflowRunId: string | null
  proposedBy: "user" | "agent" | "system"
  trigger: string
  rationale: string
  status: "pending_review" | "approved" | "rejected"
  approvalCheckpointId: string | null
  // 审批闭环数据（GET 路由已补全返回）
  reviewedBy: string | null
  reviewedAt: string | null
  rejectedReason: string | null
  createdAt: string
  updatedAt: string
}

interface SkillDraftsResponse {
  success: boolean
  data: {
    drafts: SkillDraft[]
    stats: { pending_review: number; approved: number; rejected: number }
    total: number
    contractVersion: string
  }
}

const STATUS_META: Record<SkillDraft["status"], { label: string; color: string; icon: LucideIcon }> = {
  pending_review: { label: "待审批", color: "bg-warning/15 text-warning border-warning/30", icon: Clock },
  approved: { label: "已批准", color: "bg-success/15 text-success border-success/30", icon: CheckCircle2 },
  rejected: { label: "已驳回", color: "bg-muted text-muted-foreground border-border", icon: XCircle },
}

const PROPOSED_BY_META: Record<SkillDraft["proposedBy"], { label: string; icon: LucideIcon }> = {
  user: { label: "用户主动提议", icon: User },
  agent: { label: "Agent 自动生成", icon: Bot },
  system: { label: "系统触发", icon: Server },
}

const STATUS_TABS: Array<{ value: SkillDraft["status"] | "all"; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending_review", label: "待审批" },
  { value: "approved", label: "已批准" },
  { value: "rejected", label: "已驳回" },
]

export default function SkillDraftsPage() {
  const [data, setData] = useState<SkillDraftsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<SkillDraft["status"] | "all">("pending_review")
  const [actionPending, setActionPending] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  // P2-2：前端 RBAC 预检——审批需 MEMBER+ 权限，VIEWER 只读
  const { data: session } = useSession();
  const { members, isLoading: membersLoading } = useWorkspaceData();
  const currentRole: WorkspaceRole =
    (members.find((m) => m.email === session?.user?.email)?.role as WorkspaceRole) ?? "VIEWER";
  const canReview = isWritable(currentRole);

  // 治理面收敛（2026-08-29）：自学习草稿属治理审批面，普通用户无直接使用价值，
  // 页面仅对全局管理员开放（与 channels/models 同款守卫；settings 侧栏入口已 adminOnly 隐藏）
  const isAdminUser = session?.user?.role === "admin";
  const canAccess = !!session && !membersLoading && isAdminUser;

  const fetchDrafts = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const url =
        activeTab === "all"
          ? "/api/skill-drafts"
          : `/api/skill-drafts?status=${activeTab}`
      // P0 修复：必须走 fetchWithWorkspace 注入 x-workspace-id header，
      // 否则 withRBAC 会 fallback 到 "default" workspace，跨 workspace 时返回错误数据或空列表
      const res = await fetchWithWorkspace(url, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = (await res.json()) as SkillDraftsResponse
      setData(body)
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }, [activeTab])

  useEffect(() => {
    // 仅管理员可访问时才拉取数据（普通用户避免无效 403 请求）
    if (!canAccess) return
    void fetchDrafts()
  }, [fetchDrafts, canAccess])

  /** 批准草稿 */
  const handleApprove = async (draft: SkillDraft) => {
    // P2-2：VIEWER 前端拦截
    if (!canReview) {
      toast.error("权限不足：审批自学习草稿需 MEMBER 及以上权限")
      return
    }
    if (!confirm(`确认批准此草稿升级到 Skill 资产库？\n\n${draft.skillDraftId}\n触发：${draft.trigger}`)) return
    setActionPending(draft.skillDraftId)
    try {
      const res = await fetchWithWorkspace(`/api/skill-drafts/${encodeURIComponent(draft.skillDraftId)}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // P0-1 修复：不再传 approvedBy，后端强制从会话提取 ctx.userId
        // 移除硬编码占位注释，让审计日志 detail 直接由后端 trigger 摘要生成
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      toast.success(`已批准草稿 ${draft.skillDraftId.slice(0, 20)}…`)
      void fetchDrafts()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批准失败")
    } finally {
      setActionPending(null)
    }
  }

  /** 驳回草稿 */
  const handleReject = async (draft: SkillDraft) => {
    // P2-2：VIEWER 前端拦截
    if (!canReview) {
      toast.error("权限不足：驳回自学习草稿需 MEMBER 及以上权限")
      return
    }
    const reason = prompt(`确认驳回此草稿？\n请输入驳回原因：\n\n${draft.skillDraftId}`)
    if (!reason) return
    setActionPending(draft.skillDraftId)
    try {
      const res = await fetchWithWorkspace(`/api/skill-drafts/${encodeURIComponent(draft.skillDraftId)}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // P0-1 修复：不再传 rejectedBy，后端强制从会话提取 ctx.userId
        body: JSON.stringify({ reason }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      toast.success(`已驳回草稿 ${draft.skillDraftId.slice(0, 20)}…`)
      void fetchDrafts()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "驳回失败")
    } finally {
      setActionPending(null)
    }
  }

  return (
    <PageTransition>
      {/* §L.19：统一"记忆体版式规范" —— max-w-7xl 居中 + py-6 px-6 留白 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        {/* Header */}
        <PageHeader
          title="Skills 自学习草稿"
          description="Agent 基于执行反馈自动提议的技能升级（M12+ 升级到 Skill 资产库；当前仅审批）"
        />

      {/* 权限守卫：治理审批面仅全局管理员可访问（与 channels/models 同款惯例） */}
      {!canAccess ? (
        isAdminUser === false && !!session ? (
          <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3">
            <ShieldCheck className="size-8 text-muted-foreground mx-auto" />
            <div className="text-sm font-semibold">仅管理员可访问</div>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              自学习草稿属治理审批面（Agent 技能升级建议的批准/驳回），普通用户无直接使用价值，仅系统管理员可查看与审批。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="border border-border rounded-lg p-4 bg-card animate-pulse">
                <div className="h-3 w-12 bg-accent/40 rounded mb-2" />
                <div className="h-6 w-8 bg-accent/50 rounded" />
              </div>
            ))}
          </div>
        )
      ) : (
      <>
      {/* 状态概览 */}
      {data ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard label="总数" value={data.data.total} tone="info" />
          <StatCard
            label="待审批"
            value={data.data.stats.pending_review}
            tone="warning"
            highlight={activeTab === "pending_review"}
          />
          <StatCard
            label="已批准"
            value={data.data.stats.approved}
            tone="success"
            highlight={activeTab === "approved"}
          />
          <StatCard
            label="已驳回"
            value={data.data.stats.rejected}
            tone="muted"
            highlight={activeTab === "rejected"}
          />
        </div>
      ) : (
        /* P3-1：状态概览骨架屏 */
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="border border-border rounded-lg p-4 bg-card animate-pulse">
              <div className="h-3 w-12 bg-accent/40 rounded mb-2" />
              <div className="h-6 w-8 bg-accent/50 rounded" />
            </div>
          ))}
        </div>
      )}

      {/* Tab 过滤 */}
      <div className="flex items-center gap-1.5 text-xs">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value}
            onClick={() => setActiveTab(tab.value)}
            data-testid={`skill-drafts-tab-${tab.value}`}
            className={cn(
              "px-3 py-1.5 rounded-lg transition-colors",
              activeTab === tab.value
                ? "bg-primary text-primary-foreground font-semibold"
                : "bg-card/30 text-muted-foreground hover:bg-accent/40",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 列表 */}
      {error ? (
        <div className="border border-danger/20 bg-danger/5 rounded-lg p-4 text-xs text-danger flex items-start gap-2">
          <AlertCircle className="size-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">加载失败</div>
            <div className="mt-1 text-muted-foreground">{error}</div>
            <button onClick={() => void fetchDrafts()} className="mt-2 underline text-xs">
              重试
            </button>
          </div>
        </div>
      ) : loading ? (
        /* P3-1：loading 骨架屏（原实现 loading 时列表区域直接空白） */
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="border border-border rounded-lg p-4 bg-card animate-pulse">
              <div className="flex items-center gap-2 mb-2">
                <div className="h-5 w-16 bg-accent/50 rounded" />
                <div className="h-4 w-32 bg-accent/40 rounded" />
              </div>
              <div className="h-3 w-full bg-accent/30 rounded mb-1.5" />
              <div className="h-3 w-2/3 bg-accent/30 rounded" />
            </div>
          ))}
        </div>
      ) : data && data.data.drafts.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <Sparkles className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无{activeTab === "all" ? "" : STATUS_TABS.find((t) => t.value === activeTab)?.label}草稿</h3>
          <p className="text-xs text-muted-foreground mt-1">
            {activeTab === "pending_review"
              ? "Agent 基于执行反馈会自动生成草稿；目前还没有待审批的草稿"
              : "切换其他 tab 查看"}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {data?.data.drafts.map((d) => (
            <DraftCard
              key={d.skillDraftId}
              draft={d}
              expanded={expandedId === d.skillDraftId}
              onToggle={() => setExpandedId(expandedId === d.skillDraftId ? null : d.skillDraftId)}
              onApprove={() => void handleApprove(d)}
              onReject={() => void handleReject(d)}
              actionPending={actionPending === d.skillDraftId}
            />
          ))}
        </div>
      )}

      </>
      )}

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：<code className="px-1 bg-card/40 rounded">LearnedSkillDraft</code> 表 +
        审批 API：<code className="px-1 bg-card/40 rounded">/api/skill-drafts/[id]/{`{approve,reject}`}</code>。
        治理对齐：§4.2 默认禁止高危自动修改 + §6.5 审批与 AuditLog 强关联。
      </div>
    </div>
    </PageTransition>
  )
}

// ============================================================
// 子组件
// ============================================================

function StatCard({
  label,
  value,
  tone,
  highlight,
}: {
  label: string
  value: number
  tone: "info" | "success" | "warning" | "muted"
  highlight?: boolean
}) {
  const toneColor =
    tone === "success"
      ? "text-success"
      : tone === "warning"
      ? "text-warning"
      : tone === "info"
      ? "text-info"
      : "text-muted-foreground"
  return (
    <div
      className={cn(
        "border rounded-lg p-3 bg-card transition-colors",
        highlight ? "border-primary/50 bg-primary/5" : "border-border/50",
      )}
    >
      <div className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</div>
      <div className={cn("text-2xl font-bold mt-1 font-mono", toneColor)}>{value}</div>
    </div>
  )
}

function DraftCard({
  draft,
  expanded,
  onToggle,
  onApprove,
  onReject,
  actionPending,
}: {
  draft: SkillDraft
  expanded: boolean
  onToggle: () => void
  onApprove: () => void
  onReject: () => void
  actionPending: boolean
}) {
  const statusMeta = STATUS_META[draft.status]
  const proposedByMeta = PROPOSED_BY_META[draft.proposedBy]
  const StatusIcon = statusMeta.icon
  const ProposedByIcon = proposedByMeta.icon
  const isPending = draft.status === "pending_review"

  return (
    <div
      data-testid={`skill-draft-card-${draft.skillDraftId}`}
      className="border border-border/50 rounded-lg bg-card/30 hover:bg-card/60 transition-colors overflow-hidden"
    >
      <button
        onClick={onToggle}
        className="w-full flex items-start gap-3 p-4 text-left"
      >
        <div className="shrink-0 mt-0.5">
          <StatusIcon className={cn("size-4", isPending ? "text-warning" : draft.status === "approved" ? "text-success" : "text-muted-foreground")} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={cn("text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border", statusMeta.color)}>
              {statusMeta.label}
            </span>
            <span className="text-[10px] text-muted-foreground flex items-center gap-1">
              <ProposedByIcon className="size-3" />
              {proposedByMeta.label}
            </span>
            <span className="text-[10px] text-muted-foreground">
              {new Date(draft.createdAt).toLocaleString("zh-CN")}
            </span>
          </div>
          <div className="mt-1 text-sm font-medium">
            <span className="text-muted-foreground text-xs">source: </span>
            <code className="text-xs">{draft.sourceSkillId}</code>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            触发：{draft.trigger}
          </div>
        </div>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-180",
          )}
        />
      </button>

      {expanded && (
        <div className="border-t border-border/30 bg-background/30 p-4 space-y-3 text-xs">
          <div>
            <div className="text-muted-foreground text-[10px] uppercase tracking-wider mb-1">提议理由</div>
            <div className="text-foreground">{draft.rationale}</div>
          </div>
          {draft.sourceWorkflowRunId && (
            <div>
              <div className="text-muted-foreground text-[10px] uppercase tracking-wider mb-1">来源工作流</div>
              <code className="text-[10px]">{draft.sourceWorkflowRunId}</code>
            </div>
          )}
          {draft.approvalCheckpointId && (
            <div>
              <div className="text-muted-foreground text-[10px] uppercase tracking-wider mb-1">审批检查点</div>
              <code className="text-[10px]">{draft.approvalCheckpointId}</code>
            </div>
          )}

          {/* 审批闭环数据：已审批/已驳回 时展示审批人 + 时间 + 驳回原因 */}
          {!isPending && draft.reviewedBy && (
            <div className="pt-2 border-t border-border/20 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground text-[10px] uppercase tracking-wider">审批人</span>
                <code className="text-[10px]">{draft.reviewedBy}</code>
                {draft.reviewedAt && (
                  <span className="text-[10px] text-muted-foreground">
                    {new Date(draft.reviewedAt).toLocaleString("zh-CN")}
                  </span>
                )}
              </div>
              {draft.status === "rejected" && draft.rejectedReason && (
                <div>
                  <div className="text-muted-foreground text-[10px] uppercase tracking-wider mb-1">驳回原因</div>
                  <div className="text-foreground">{draft.rejectedReason}</div>
                </div>
              )}
            </div>
          )}

          {isPending && (
            <div className="flex items-center gap-2 pt-2 border-t border-border/20">
              <button
                onClick={onApprove}
                disabled={actionPending}
                data-testid={`approve-btn-${draft.skillDraftId}`}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-success text-success-foreground hover:bg-success/90 transition-colors disabled:opacity-50"
              >
                {actionPending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
                批准
              </button>
              <button
                onClick={onReject}
                disabled={actionPending}
                data-testid={`reject-btn-${draft.skillDraftId}`}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-danger/30 text-danger hover:bg-danger/10 transition-colors disabled:opacity-50"
              >
                <XCircle className="size-3.5" />
                驳回
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
