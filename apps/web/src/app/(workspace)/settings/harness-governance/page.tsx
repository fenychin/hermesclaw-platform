/**
 * /settings/harness-governance —— Harness Canary / Rollback 治理中心
 *
 * 数据源：
 *   GET /api/harness/proposals  — Harness Bundle 生命周期状态
 *   GET /api/rollbacks           — 回滚历史
 * 写操作：
 *   POST /api/rollbacks          — 触发回滚（critical，需 confirm=true）
 *   POST /api/rollbacks/[id]/retry — 重试失败的回滚
 *
 * @module apps/web
 */

"use client"

import { useState, useEffect, useCallback } from "react"
import { cn } from "@/lib/utils"
import { fetchWithWorkspace } from "@/lib/api-client"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import { GovernanceEvidencePanel } from "@/components/governance/GovernanceEvidencePanel"
import {
  GitBranch,
  RefreshCw,
  ShieldCheck,
  RotateCcw,
  AlertTriangle as AlertTriangleIcon,
  CheckCircle,
  XCircle,
  Circle,
  Clock,
  TrendingUp,
  TrendingDown,
  Play,
  Pause,
  Archive,
  Zap,
} from "lucide-react"

// ---- 类型定义 ----

interface HarnessProposal {
  id: string
  proposalId: string
  triggerReason: string
  status: string // draft | approved | canary | active | deprecated | rolled-back
  problemStatement?: string
  affectedAgents: string[]
  canaryWindowHours?: number
  canaryStartedAt?: string
  canaryEndAt?: string
  createdAt: string
  errorRate?: number
  successRate?: number
}

interface RollbackItem {
  id: string
  canaryId: string
  status: string // pending | in_progress | completed | failed
  reason: string
  triggeredBy: string
  createdAt: string
  completedAt?: string
  errorMessage?: string
}

// ---- 生命周期状态机 ----

const LIFECYCLE_STATES = [
  { key: "draft", label: "草稿", icon: Circle, color: "text-muted-foreground" },
  { key: "approved", label: "已审批", icon: CheckCircle, color: "text-success" },
  { key: "canary", label: "灰度中", icon: Play, color: "text-warning", pulse: true },
  { key: "active", label: "已激活", icon: Zap, color: "text-success" },
  { key: "deprecated", label: "已废弃", icon: Archive, color: "text-muted-foreground" },
  { key: "rolled-back", label: "已回滚", icon: RotateCcw, color: "text-danger" },
] as const

// ---- 组件 ----

export default function HarnessGovernancePage() {
  const [proposals, setProposals] = useState<HarnessProposal[]>([])
  const [rollbacks, setRollbacks] = useState<RollbackItem[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rollbackConfirm, setRollbackConfirm] = useState<{
    proposalId: string
    canaryId?: string
  } | null>(null)
  const [operatingId, setOperatingId] = useState<string | null>(null)
  const [actionResult, setActionResult] = useState<{
    type: "success" | "error"
    message: string
  } | null>(null)

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoading(true)
      setError(null)
    }
    try {
      const [proposalsRes, rollbacksRes] = await Promise.all([
        fetchWithWorkspace("/api/harness/proposals"),
        fetchWithWorkspace("/api/rollbacks"),
      ])
      if (!proposalsRes.ok) throw new Error(`Proposals HTTP ${proposalsRes.status}`)
      if (!rollbacksRes.ok) throw new Error(`Rollbacks HTTP ${rollbacksRes.status}`)

      const proposalsData = await proposalsRes.json()
      const rollbacksData = await rollbacksRes.json()

      setProposals(proposalsData.proposals ?? proposalsData.data?.proposals ?? [])
      setRollbacks(
        rollbacksData.data?.rollbacks ?? rollbacksData.data ?? rollbacksData.rollbacks ?? [],
      )
      setIsLoading(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // 清除操作结果
  useEffect(() => {
    if (actionResult) {
      const t = setTimeout(() => setActionResult(null), 5000)
      return () => clearTimeout(t)
    }
  }, [actionResult])

  // ---- 触发回滚 ----
  const handleRollback = async () => {
    if (!rollbackConfirm) return
    const { proposalId, canaryId } = rollbackConfirm
    setRollbackConfirm(null)
    setOperatingId(proposalId)
    setActionResult(null)
    try {
      const res = await fetchWithWorkspace("/api/rollbacks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          canaryId: canaryId ?? proposalId,
          reason: "手动触发回滚",
          confirm: true,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) {
        throw new Error(data.error || "回滚操作失败")
      }
      setActionResult({ type: "success", message: "harness.rollback.completed — 回滚已成功执行" })
      await fetchData(true)
    } catch (err) {
      setActionResult({
        type: "error",
        message: `harness.rollback.failed — ${err instanceof Error ? err.message : String(err)}`,
      })
    } finally {
      setOperatingId(null)
    }
  }

  // ---- 重试回滚 ----
  const handleRetryRollback = async (rollbackId: string) => {
    setOperatingId(rollbackId)
    setActionResult(null)
    try {
      const res = await fetchWithWorkspace(`/api/rollbacks/${rollbackId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) {
        throw new Error(data.error || "重试回滚失败")
      }
      setActionResult({ type: "success", message: "回滚重试已提交" })
      await fetchData(true)
    } catch (err) {
      setActionResult({
        type: "error",
        message: `重试失败：${err instanceof Error ? err.message : String(err)}`,
      })
    } finally {
      setOperatingId(null)
    }
  }

  const canaryProposals = proposals.filter((p) => p.status === "canary")
  const activeProposals = proposals.filter((p) => p.status === "active")
  const rolledBackProposals = proposals.filter((p) => p.status === "rolled-back")

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        {activeProposals.length > 0 && (
          <GovernanceEvidencePanel proposalId={activeProposals[0].proposalId} compact />
        )}
        <PageHeader
          title="Harness 治理中心"
          description="Harness Bundle 生命周期管理、Canary 灰度观察与回滚控制"
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <button
            onClick={() => fetchData(false)}
            disabled={isLoading}
          className="self-start md:self-auto flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 操作结果反馈 */}
      {actionResult && (
        <div
          className={cn(
            "border rounded-lg p-3 text-sm",
            actionResult.type === "success"
              ? "border-success/30 bg-success/5 text-success"
              : "border-danger/30 bg-danger/5 text-danger",
          )}
        >
          {actionResult.type === "success" ? (
            <CheckCircle className="size-4 inline mr-1" />
          ) : (
            <XCircle className="size-4 inline mr-1" />
          )}
          {actionResult.message}
        </div>
      )}

      {/* 错误 */}
      {error && (
        <div className="border border-danger/30 bg-danger/5 rounded-lg p-4 text-sm text-danger">
          加载失败：{error}
          <button onClick={() => fetchData(false)} className="ml-3 underline">
            重试
          </button>
        </div>
      )}

      {/* 加载态 */}
      {isLoading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-32 bg-accent/30 rounded-lg animate-pulse border border-border/40" />
          ))}
        </div>
      ) : proposals.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <GitBranch className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无 Harness 提案</h3>
          <p className="text-xs text-muted-foreground mt-1">
            当前工作区尚未生成任何 Harness 升级提案。系统进化评估引擎将在运行中自动生成提案。
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 灰度中 */}

          {/* 灰度中 Canary */}
          {canaryProposals.length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Play className="size-4 text-warning animate-pulse" />
                <h3 className="text-sm font-bold text-warning uppercase tracking-wider">
                  灰度中 ({canaryProposals.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 gap-3">
                {canaryProposals.map((p) => (
                  <CanaryProposalCard
                    key={p.id}
                    proposal={p}
                    onRollback={() => setRollbackConfirm({ proposalId: p.proposalId, canaryId: p.id })}
                    isOperating={operatingId === p.id || operatingId === p.proposalId}
                  />
                ))}
              </div>
            </section>
          )}

          {/* 已激活 */}
          {activeProposals.length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Zap className="size-4 text-success" />
                <h3 className="text-sm font-bold text-success uppercase tracking-wider">
                  已激活 ({activeProposals.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {activeProposals.map((p) => (
                  <ProposalCard key={p.id} proposal={p} />
                ))}
              </div>
            </section>
          )}

          {/* 其他状态 */}
          {proposals.filter((p) => p.status !== "canary" && p.status !== "active").length > 0 && (
            <section>
              <div className="flex items-center gap-2 mb-3">
                <Clock className="size-4 text-muted-foreground" />
                <h3 className="text-sm font-bold text-muted-foreground uppercase tracking-wider">
                  全部提案
                </h3>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {proposals
                  .filter((p) => p.status !== "canary" && p.status !== "active")
                  .map((p) => (
                    <ProposalCard key={p.id} proposal={p} />
                  ))}
              </div>
            </section>
          )}

          {/* 回滚历史 */}
          <section>
            <div className="flex items-center gap-2 mb-3">
              <RotateCcw className="size-4 text-muted-foreground" />
              <h3 className="text-sm font-bold text-muted-foreground uppercase tracking-wider">
                回滚历史 ({rollbacks.length})
              </h3>
            </div>
            {rollbacks.length === 0 ? (
              <div className="text-xs text-muted-foreground text-center py-4 border border-dashed border-border rounded-lg">
                暂无回滚记录
              </div>
            ) : (
              <div className="space-y-2">
                {rollbacks.map((r) => (
                  <div
                    key={r.id}
                    className="bg-card border border-border rounded-lg p-3 flex items-center justify-between text-xs"
                  >
                    <div>
                      <span className="font-mono font-bold">{r.id}</span>
                      <span className="text-muted-foreground ml-2">
                        {r.reason} · {new Date(r.createdAt).toLocaleString("zh-CN")}
                      </span>
                      <span
                        className={cn(
                          "ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-bold",
                          r.status === "completed"
                            ? "bg-success/10 text-success"
                            : r.status === "failed"
                              ? "bg-danger/10 text-danger"
                              : "bg-warning/10 text-warning",
                        )}
                      >
                        {r.status}
                      </span>
                    </div>
                    {r.status === "failed" && (
                      <button
                        onClick={() => handleRetryRollback(r.id)}
                        disabled={operatingId === r.id}
                        className="text-xs text-warning hover:text-warning/80 underline disabled:opacity-50"
                      >
                        重试
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* 回滚二次确认弹窗 */}
      {rollbackConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 backdrop-blur-sm">
          <div className="bg-card border border-border rounded-lg shadow-lg p-6 max-w-md w-full mx-4 space-y-4">
            <div className="flex items-center gap-2 text-danger">
              <AlertTriangleIcon className="size-5" />
              <h3 className="font-bold text-sm">确认回滚 Harness Bundle</h3>
            </div>
            <p className="text-sm text-foreground">
              你即将回滚提案 <span className="font-mono font-bold text-warning">{rollbackConfirm.proposalId}</span>。
              此操作为 critical 级别，将恢复 Harness 配置到上一个快照状态。
            </p>
            <div className="bg-warning/5 border border-warning/20 rounded-lg p-3 text-[11px] text-warning">
              <strong>回滚路径：</strong>若回滚操作失败，前端将展示
              harness.rollback.failed 结果，并可通过&quot;重试&quot;按钮重新提交。
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRollbackConfirm(null)}
                className="flex-1 py-2 rounded-lg text-xs font-medium text-muted-foreground border border-border hover:bg-accent/40 transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleRollback}
                disabled={operatingId !== null}
                className="flex-1 py-2 rounded-lg text-xs font-bold text-destructive-foreground bg-danger hover:bg-danger/90 transition-colors disabled:opacity-50"
              >
                {operatingId !== null ? "执行中..." : "确认回滚"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 数据源说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30">
        数据源：Harness Proposals (GET /api/harness/proposals) · Rollbacks (GET /api/rollbacks, POST /api/rollbacks)。回滚操作为 critical 级别，需 confirm=true 二次确认。
      </div>
      </div>
    </PageTransition>
  )
}

// ============================================================
// 子组件
// ============================================================

/** 灰度中提案卡片 —— 含进度条 */
function CanaryProposalCard({
  proposal,
  onRollback,
  isOperating,
}: {
  proposal: HarnessProposal
  onRollback: () => void
  isOperating: boolean
}) {
  const status = LIFECYCLE_STATES.find((s) => s.key === "canary") ?? LIFECYCLE_STATES[0]
  const Icon = status.icon

  const errorRate = proposal.errorRate ?? 0
  const successRate = proposal.successRate ?? 0

  // 是否异常
  const isErrorHigh = errorRate > 20
  const isSuccessLow = successRate < 90

  const canaryEndAt = proposal.canaryEndAt
    ? new Date(proposal.canaryEndAt).toLocaleString("zh-CN")
    : "—"

  return (
    <div
      className={cn(
        "bg-card border rounded-lg p-4 space-y-3",
        isErrorHigh || isSuccessLow
          ? "border-warning/40 bg-warning/5"
          : "border-warning/20",
      )}
    >
      {/* 顶部 */}
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono font-bold text-sm">{proposal.proposalId}</span>
            <span
              className={cn(
                "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold",
                "animate-pulse",
                "bg-warning/10 text-warning border-warning/30",
              )}
            >
              <Icon className="size-3" />
              {status.label}
            </span>
          </div>
          <div className="text-[11px] text-muted-foreground mt-1">
            {proposal.triggerReason}
          </div>
        </div>
        <button
          onClick={onRollback}
          disabled={isOperating}
          className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-danger/10 border border-danger/20 text-danger hover:bg-danger/20 transition-colors disabled:opacity-50"
        >
          <RotateCcw className="size-3" />
          {isOperating ? "回滚中..." : "回滚"}
        </button>
      </div>

      {/* Canary 进度条 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="flex items-center gap-1">
            <TrendingUp className="size-3 text-success" />
            成功率
          </span>
          <span className={cn("font-mono font-bold", isSuccessLow ? "text-danger" : "text-success")}>
            {successRate.toFixed(1)}%
          </span>
        </div>
        <div className="w-full h-2 bg-accent/40 rounded-full overflow-hidden">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-500",
              isSuccessLow ? "bg-danger" : "bg-success",
            )}
            style={{ width: `${Math.min(100, successRate)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[10px]">
          <span className="flex items-center gap-1">
            <TrendingDown className="size-3 text-danger" />
            错误率
          </span>
          <span className={cn("font-mono font-bold", isErrorHigh ? "text-danger" : "text-muted-foreground")}>
            {errorRate.toFixed(1)}%
          </span>
        </div>
        <div className="w-full h-2 bg-accent/40 rounded-full overflow-hidden">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-500",
              isErrorHigh ? "bg-danger" : "bg-muted-foreground",
            )}
            style={{ width: `${Math.min(100, errorRate)}%` }}
          />
        </div>
      </div>

      {/* 阈值参考 */}
      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
        <span>阈值: 成功率 &gt; 90%, 错误率 &lt; 5%</span>
        <span>观察截止: {canaryEndAt}</span>
      </div>

      {/* 高级信息（折叠） */}
      <details className="text-[10px] text-muted-foreground group">
        <summary className="cursor-pointer hover:text-foreground transition-colors">
          高级信息
        </summary>
        <div className="mt-2 space-y-1 bg-accent/10 rounded-lg p-2">
          <div>Canary Started: {proposal.canaryStartedAt ? new Date(proposal.canaryStartedAt).toLocaleString("zh-CN") : "—"}</div>
          <div>Canary End: {canaryEndAt}</div>
          <div>Window Hours: {proposal.canaryWindowHours ?? 24}h</div>
          <div>
            受影响 Agent:{" "}
            {proposal.affectedAgents.length > 0
              ? proposal.affectedAgents.join(", ")
              : "—"}
          </div>
        </div>
      </details>
    </div>
  )
}

/** 普通提案卡片 */
function ProposalCard({ proposal }: { proposal: HarnessProposal }) {
  const status = LIFECYCLE_STATES.find((s) => s.key === proposal.status) ?? LIFECYCLE_STATES[0]
  const Icon = status.icon

  return (
    <div className="bg-card border border-border rounded-lg p-3 space-y-2 hover:border-primary/20 transition-all">
      <div className="flex items-center justify-between">
        <span className="font-mono font-bold text-xs">{proposal.proposalId}</span>
        <span
          className={cn(
            "flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold",
            proposal.status === "active"
              ? "bg-success/10 text-success border-success/30"
              : proposal.status === "rolled-back"
                ? "bg-danger/10 text-danger border-danger/30"
                : "bg-muted/30 text-muted-foreground border-border",
          )}
        >
          <Icon className="size-3" />
          {status.label}
        </span>
      </div>
      <div className="text-[11px] text-muted-foreground truncate">
        {proposal.triggerReason}
      </div>
      <div className="text-[10px] text-muted-foreground/60 flex items-center justify-between">
        <span>创建: {new Date(proposal.createdAt).toLocaleString("zh-CN")}</span>
        <span>
          Agent: {proposal.affectedAgents.length > 0 ? proposal.affectedAgents.join(", ") : "—"}
        </span>
      </div>
    </div>
  )
}