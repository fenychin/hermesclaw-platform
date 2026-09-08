/**
 * /settings/runtime-approvals —— Runtime 审批面板（M8 任务 3）
 *
 * 在现有 Approval 面板基础上增加 Runtime 相关审批请求的展示：
 * - operationType / riskLevel / 发起时间 / 剩余有效期
 * - Hermes 侧 / OpenClaw 侧 差异化标识（颜色徽章 + 操作差异提示）
 * - OpenClaw 侧操作显式展示"配置快照回退"机制
 * - 批准/拒绝按钮调用 `/api/runtime/approvals/{id}/decide`
 *
 * @module apps/web
 */

"use client"

import { useState, useEffect, useMemo } from "react"
import {
  useRuntimeApprovals,
  useRuntimeApprovalActions,
} from "@/hooks/use-runtime-approvals"
import { useUser } from "@/hooks/use-user"
import { AuditTracePanel } from "@/components/m8/AuditTracePanel"
import { toast } from "sonner"
import {
  ShieldAlert,
  ShieldCheck,
  Clock,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Server,
  Cloud,
  RotateCcw,
  History,
  Eye,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { BRAND, DOMAIN_LABEL } from "@/lib/branding"
import { PageHeader } from "@/components/common/page-header"
import { PageTransition } from "@/components/common/PageTransition"
import type { RuntimeApprovalItem, RuntimeApprovalStatus } from "@/hooks/use-runtime-approvals"

type Domain = "hermes" | "openclaw"

const STATUS_META: Record<RuntimeApprovalStatus, { label: string; color: string }> = {
  pending: { label: "待审批", color: "bg-warning/15 text-warning border-warning/30" },
  approved: { label: "已批准", color: "bg-info/15 text-info border-info/30" },
  rejected: { label: "已拒绝", color: "bg-danger/15 text-danger border-danger/30" },
  expired: { label: "已过期", color: "bg-muted text-muted-foreground border-border" },
  executing: { label: "执行中", color: "bg-brand-blue/15 text-brand-blue border-brand-blue/30" },
  executed: { label: "已执行", color: "bg-success/15 text-success border-success/30" },
  failed: { label: "执行失败", color: "bg-danger/15 text-danger border-danger/30" },
}

const RISK_META: Record<string, { label: string; color: string }> = {
  low: { label: "LOW", color: "bg-success/10 text-success border-success/20" },
  medium: { label: "MEDIUM", color: "bg-warning/10 text-warning border-warning/20" },
  high: { label: "HIGH", color: "bg-danger/10 text-danger border-danger/20" },
  critical: { label: "CRITICAL", color: "bg-danger/20 text-danger border-danger/40" },
}

/**
 * OpenClaw 侧审批的回退说明映射
 * —— 用户在审批详情中能看到"如果拒绝或失败将如何回退"
 */
const OPENCLAW_ROLLBACK_HINT: Record<string, string> = {
  openclaw_change_production_channel_credential:
    "回退机制：系统在执行前会快照执行运行时配置，失败时自动从快照恢复；旧 Token 不会保留。",
  openclaw_revoke_paired_device:
    "回退机制：设备撤销不可自动恢复——补偿将记录 recovery plan，需人工扫码重新配对。",
  openclaw_modify_trusted_mcp_tools:
    "回退机制：系统在执行前会快照执行运行时配置的 MCP Server 段，失败时自动从快照恢复；MCP 工具白名单恢复至变更前。",
}

function formatCountdown(ms: number): string {
  if (ms <= 0) return "已超时"
  const totalSecs = Math.floor(ms / 1000)
  const hours = Math.floor(totalSecs / 3600)
  const minutes = Math.floor((totalSecs % 3600) / 60)
  const seconds = totalSecs % 60
  return `${hours.toString().padStart(2, "0")}:${minutes
    .toString()
    .padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`
}

export default function RuntimeApprovalsPage() {
  // 2026-09-08 蓝端修复：workspaceId 改从 useUser Zustand store 读取（AppShell 注入）。
  // 此前 useWorkspaceData().workspace.id 恒为空字符串，queryKey 永远相同且服务端查询隔离失效。
  const workspaceId = useUser((s) => s.workspaceId)

  const [statusFilter, setStatusFilter] = useState<"pending" | "all">("pending")
  const [domainFilter, setDomainFilter] = useState<"all" | Domain>("all")
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // 倒计时（每 1s 刷新 now，使倒计时实时）
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const { approvals, total, isLoading, error, refresh } = useRuntimeApprovals(
    workspaceId,
    {
      status: statusFilter === "all" ? undefined : (statusFilter as RuntimeApprovalStatus),
      domain: domainFilter === "all" ? undefined : domainFilter,
      pageSize: 50,
    },
  )
  const { decide, isSubmitting } = useRuntimeApprovalActions(workspaceId)

  // 倒计时：客户端根据 expiresAt 计算 remainingMs
  const enriched = useMemo(
    () =>
      approvals.map((a) => ({
        ...a,
        remainingMs: new Date(a.expiresAt).getTime() - now,
      })),
    [approvals, now],
  )

  const handleDecide = async (
    id: string,
    decision: "approved" | "rejected",
  ) => {
    // M8 关键约束：直接在控制台拒绝也是高风险行为（MEMBER）。
    // 2026-09-08 蓝端修复：原 workspace 引用随 useWorkspaceData 移除；
    // 服务端 decide 路由通过 actorFromSession() 自行推导操作人，
    // decidedBy 参数服务端 BodySchema 不消费，仅作占位透传。
    if (!workspaceId) return
    const reason = decision === "rejected" ? "M8 演示拒绝" : undefined
    const ok = await decide(id, decision, workspaceId, reason)
    if (ok) {
      toast.success(`Runtime 审批已${decision === "approved" ? "批准" : "拒绝"}`)
      refresh()
    } else {
      toast.error("操作失败")
    }
  }

  return (
    <PageTransition>
      {/* §L.20：统一「记忆体版式规范」 */}
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="Runtime 审批中心"
          description={`${DOMAIN_LABEL.hermes} Runtime 与 ${DOMAIN_LABEL.openclaw} 网关服务高风险操作的审批与回滚追踪`}
        />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div />
          <button
            onClick={refresh}
            disabled={isLoading}
          className="self-start md:self-auto flex items-center gap-2 text-xs px-3 py-1.5 border border-border rounded-lg hover:bg-accent/40 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", isLoading && "animate-spin")} /> 刷新
        </button>
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap gap-1.5">
          {[
            { v: "pending" as const, l: "待审批" },
            { v: "all" as const, l: "全部" },
          ].map((t) => (
            <button
              key={t.v}
              onClick={() => setStatusFilter(t.v)}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all border",
                statusFilter === t.v
                  ? "bg-primary text-primary-foreground border-primary  font-semibold"
                  : "border-border text-muted-foreground hover:bg-accent/40",
              )}
            >
              {t.l}
            </button>
          ))}
          <div className="ml-3 flex gap-1.5 border-l border-border pl-3">
            {[
              { v: "all" as const, l: "全部域" },
              { v: "hermes" as const, l: DOMAIN_LABEL.hermes },
              { v: "openclaw" as const, l: DOMAIN_LABEL.openclaw },
            ].map((t) => (
              <button
                key={t.v}
                onClick={() => setDomainFilter(t.v)}
                className={cn(
                  "px-3 py-1 rounded-lg text-xs font-medium transition-all border",
                  domainFilter === t.v
                    ? "bg-accent text-foreground border-accent"
                    : "border-transparent text-muted-foreground hover:bg-accent/40",
                )}
              >
                {t.l}
              </button>
            ))}
          </div>
        </div>
        <span className="text-[10px] text-muted-foreground">
          共 {total} 条审批
        </span>
      </div>

      {/* 内容 */}
      {error && (
        <div className="border border-danger/30 bg-danger/5 rounded-lg p-4 text-sm text-danger">
          加载失败：{error} <button onClick={refresh} className="ml-3 underline">重试</button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-32 bg-accent/30 rounded-lg animate-pulse border border-border/40" />
          ))}
        </div>
      ) : enriched.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg p-12 text-center bg-card/10">
          <ShieldCheck className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无 Runtime 审批</h3>
          <p className="text-xs text-muted-foreground mt-1">
            {statusFilter === "pending"
              ? "当前 workspace 没有待审批的 Runtime 高风险操作"
              : "当前筛选条件下没有任何 Runtime 审批记录"}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {enriched.map((a) => {
            const statusMeta = STATUS_META[a.status]
            const riskMeta = RISK_META[a.riskLevel] ?? RISK_META.low
            const isOpenclaw = a.domain === "openclaw"
            const isPending = a.status === "pending"
            const isUrgent = a.remainingMs > 0 && a.remainingMs < 4 * 60 * 60 * 1000
            const isExpanded = expandedId === a.checkpointId
            const rollbackHint = isOpenclaw
              ? OPENCLAW_ROLLBACK_HINT[a.operationType]
              : null

            return (
              <div
                key={a.checkpointId}
                data-testid={`runtime-approval-${a.checkpointId}`}
                className={cn(
                  "bg-card border rounded-lg p-4 space-y-3",
                  "hover:border-primary/20 transition-all",
                  isPending && isUrgent ? "border-danger/30" : "border-border",
                )}
              >
                {/* 头部 */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="font-mono font-bold text-xs truncate">
                      {a.checkpointId}
                    </span>
                    <div
                      className={cn(
                        "flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-semibold shrink-0",
                        isPending && isUrgent
                          ? "bg-danger/10 text-danger border-danger/20 animate-pulse"
                          : "bg-accent/40 text-muted-foreground border-border",
                      )}
                    >
                      <Clock className="size-3" />
                      <span className="font-mono">
                        {a.remainingMs <= 0 ? "已超时" : formatCountdown(a.remainingMs)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {/* 域标识（区分 ORRIX Core / ORRIX Edge） */}
                    <span
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-bold border",
                        isOpenclaw
                          ? "bg-brand/15 text-brand border-brand/30"
                          : "bg-brand-blue/15 text-brand-blue border-brand-blue/30",
                      )}
                    >
                      {isOpenclaw ? (
                        <span className="flex items-center gap-1">
                          <Cloud className="size-3" />
                          {BRAND.executionPlane}
                        </span>
                      ) : (
                        <span className="flex items-center gap-1">
                          <Server className="size-3" />
                          {BRAND.controlPlane}
                        </span>
                      )}
                    </span>

                    {/* 风险等级 */}
                    <span
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-bold border uppercase",
                        riskMeta.color,
                      )}
                    >
                      {riskMeta.label}
                    </span>

                    {/* AutomationLevel */}
                    <span className="bg-primary/10 text-primary border border-primary/20 text-[10px] px-2 py-0.5 rounded-full font-bold">
                      {a.automationLevel}
                    </span>

                    {/* 状态 */}
                    <span
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-bold border",
                        statusMeta.color,
                      )}
                    >
                      {statusMeta.label}
                    </span>

                    {/* 数据源标识（M8 关键：可验证性） */}
                    {a.source === "db" && (
                      <span
                        className="text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground font-mono"
                        title="数据来自持久化 DB，可跨进程访问"
                      >
                        DB
                      </span>
                    )}
                    {a.source === "memory" && (
                      <span
                        className="text-[10px] px-2 py-0.5 rounded-full bg-info/20 text-info font-mono"
                        title="数据来自进程内存，进程重启后会重新从 DB 重建"
                      >
                        MEM
                      </span>
                    )}
                  </div>
                </div>

                {/* 操作摘要 + 发起人 */}
                <div className="flex items-start justify-between gap-3 min-w-0">
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="bg-foreground/5 border border-border px-2 py-0.5 rounded text-xs text-muted-foreground font-mono break-words">
                        {a.operationType}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground break-words">{a.actionSummary}</p>
                  </div>
                  <div className="text-xs bg-accent/20 px-3 py-1.5 rounded-lg border border-border/40 shrink-0">
                    <div className="text-hint text-[10px]">发起人</div>
                    <div className="font-mono text-foreground font-medium">
                      {a.requestedBy}
                    </div>
                  </div>
                </div>

                {/* 展开详情 */}
                <div className="border-t border-border/40 pt-2">
                  <button
                    onClick={() => setExpandedId(isExpanded ? null : a.checkpointId)}
                    className="text-[10px] font-medium text-muted-foreground hover:text-foreground flex items-center gap-1.5"
                  >
                    {isExpanded ? (
                      <>
                        <ChevronUp className="size-3" /> 收起详情
                      </>
                    ) : (
                      <>
                        <ChevronDown className="size-3" /> 展开详情 & 回退说明
                      </>
                    )}
                  </button>

                  {isExpanded && (
                    <div className="mt-2 bg-accent/10 border border-border/50 rounded-lg p-3 space-y-3 text-[11px]">
                      {/* OpenClaw 侧回退说明（M8 差异化要求） */}
                      {rollbackHint && (
                        <div className="border border-info/20 bg-info/5 rounded p-2 flex items-start gap-2">
                          <RotateCcw className="size-3.5 text-info shrink-0 mt-0.5" />
                          <div>
                            <div className="text-info font-semibold mb-0.5">回退机制</div>
                            <p className="text-muted-foreground">{rollbackHint}</p>
                          </div>
                        </div>
                      )}

                      {/* Payload 详情 */}
                      <div>
                        <div className="text-hint mb-1">操作参数:</div>
                        <pre className="font-mono text-[10px] bg-card px-2 py-1 rounded border border-border/30 overflow-x-auto">
                          {JSON.stringify(a.payload, null, 2)}
                        </pre>
                      </div>

                      {/* 执行结果 / 错误 */}
                      {a.executionResult && (
                        <div>
                          <div className="text-success font-semibold mb-0.5">执行结果:</div>
                          <pre className="font-mono text-[10px] bg-success/5 px-2 py-1 rounded border border-success/20 overflow-x-auto">
                            {JSON.stringify(a.executionResult, null, 2)}
                          </pre>
                        </div>
                      )}
                      {a.executionError && (
                        <div className="text-danger">
                          <div className="font-semibold mb-0.5">执行错误:</div>
                          <div className="font-mono text-[10px] bg-danger/5 px-2 py-1 rounded border border-danger/20">
                            {a.executionError}
                          </div>
                        </div>
                      )}

                      {/* 时间线 */}
                      <div className="text-[10px] text-muted-foreground space-y-0.5">
                        <div>发起: {new Date(a.requestedAt).toLocaleString()}</div>
                        <div>到期: {new Date(a.expiresAt).toLocaleString()}</div>
                        {a.executedAt && (
                          <div>执行开始: {new Date(a.executedAt).toLocaleString()}</div>
                        )}
                        {a.completedAt && (
                          <div>执行结束: {new Date(a.completedAt).toLocaleString()}</div>
                        )}
                        {a.decidedAt && (
                          <div>审批时间: {new Date(a.decidedAt).toLocaleString()}</div>
                        )}
                      </div>

                      {/* 审计追溯 */}
                      <AuditTracePanel
                        targetId={a.checkpointId}
                        workspaceId={a.workspaceId}
                      />
                    </div>
                  )}
                </div>

                {/* 操作按钮（pending 状态可见） */}
                {isPending && (
                  <div className="border-t border-border/40 pt-2 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => handleDecide(a.checkpointId, "rejected")}
                      data-testid={`reject-btn-${a.checkpointId}`}
                      className="text-xs px-3 py-1.5 rounded-lg border border-border text-foreground hover:text-danger hover:border-danger/30 disabled:opacity-50 flex items-center gap-1.5"
                    >
                      {isSubmitting ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <XCircle className="size-3.5" />
                      )}
                      拒绝
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => handleDecide(a.checkpointId, "approved")}
                      data-testid={`approve-btn-${a.checkpointId}`}
                      className="bg-primary hover:bg-primary/90 text-primary-foreground text-xs px-4 py-1.5 rounded-lg font-semibold  disabled:opacity-50 flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="size-3.5" />
                      批准放行
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* M8 数据可信度说明 */}
      <div className="border border-info/20 bg-info/5 rounded-lg p-4 text-[11px] text-muted-foreground space-y-2">
        <div className="flex items-start gap-2">
          <Eye className="size-4 text-info shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-foreground mb-1">数据可信度</div>
            <p>
              Runtime 审批状态来自 <code className="font-mono">RuntimeApprovalExecution</code> + <code className="font-mono">ApprovalCheckpoint</code> 双表持久化（DB）。
              标记 <code className="font-mono">DB</code> 表示来自持久化（跨进程一致），
              标记 <code className="font-mono">MEM</code> 表示来自进程内存（重启后会重建为 DB）。
            </p>
            <p className="mt-1">
              M8 演示期间，Runtime 处理由真实 CLI 子进程（或 DB 记录）驱动，
              部分 ORRIX Edge 操作（如设备配对）需要真实硬件扫码，演示期间可能显示&quot;无记录&quot;。
            </p>
          </div>
        </div>
      </div>
      </div>
    </PageTransition>
  )
}
