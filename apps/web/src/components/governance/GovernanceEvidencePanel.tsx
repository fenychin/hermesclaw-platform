"use client"

import { useState, useEffect, useCallback } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { AlertTriangle, FileInput, Brain, ScrollText, ShieldCheck } from "lucide-react"

/**
 * P1-10: Governance Evidence Panel — 治理证据面板
 *
 * 统一接入 /api/governance/evidence，展示四类信息：
 * 1. 当前输入：TaskEnvelope、请求参数
 * 2. 当前 AI 决策：policySnapshotVersion、automationLevel、riskLevel
 * 3. 当前执行证据：ExecutionEvent stream、ActionReceipt、ExecutionSummary、AuditLog traceId
 * 4. 当前人工控制点：ApprovalCheckpoint status、审批人、过期时间
 *
 * 可嵌入任何主页面，通过 props 指定查询维度。
 */

interface EvidenceData {
  input: Record<string, unknown> | null
  aiDecision: Record<string, unknown> | null
  executionEvidence: {
    events: unknown[]
    receipts: unknown[]
    summary: unknown | null
    auditLogs: unknown[]
  }
  humanControl: {
    approvalCheckpoints: unknown[]
    pendingApprovals: number
  }
}

interface GovernanceEvidencePanelProps {
  workflowRunId?: string
  agentId?: string
  proposalId?: string
  workspaceId?: string
  /** 紧凑模式（仅展示关键摘要） */
  compact?: boolean
}

export function GovernanceEvidencePanel({
  workflowRunId,
  agentId,
  proposalId,
  compact = false,
}: GovernanceEvidencePanelProps) {
  const [data, setData] = useState<EvidenceData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchEvidence = useCallback(async () => {
    const params = new URLSearchParams()
    if (workflowRunId) params.set("workflowRunId", workflowRunId)
    if (agentId) params.set("agentId", agentId)
    if (proposalId) params.set("proposalId", proposalId)

    if (!params.toString()) {
      setLoading(false)
      return
    }

    try {
      const res = await fetch(`/api/governance/evidence?${params.toString()}`)
      if (res.status === 403 || res.status === 404) {
        setError("跨 workspace 证据访问被拒绝")
        setLoading(false)
        return
      }
      if (!res.ok) throw new Error(`Evidence API error: ${res.status}`)
      const json = await res.json()
      setData(json.success ? json.data : null)
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }, [workflowRunId, agentId, proposalId])

  useEffect(() => {
    fetchEvidence()
  }, [fetchEvidence])

  if (loading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    )
  }

  if (error) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-4 flex items-center gap-2 text-destructive text-sm">
          <AlertTriangle className="size-4" />
          {error}
        </CardContent>
      </Card>
    )
  }

  if (!data) return null

  const events = data.executionEvidence.events as Array<Record<string, unknown>>
  const receipts = data.executionEvidence.receipts as Array<Record<string, unknown>>
  const summary = data.executionEvidence.summary as Record<string, unknown> | null
  const auditLogs = data.executionEvidence.auditLogs as Array<Record<string, unknown>>
  const checkpoints = data.humanControl.approvalCheckpoints as Array<Record<string, unknown>>
  const taskEnvelope = (data.input as Record<string, unknown> | null)?.taskEnvelope as Record<string, unknown> | null
  const inputContext = (data.input as Record<string, unknown> | null)?.inputContext

  return (
    <div className={`space-y-3 ${compact ? "max-h-96 overflow-y-auto" : ""}`}>
      {/* 1. 当前输入 */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs flex items-center gap-1.5 text-muted-foreground">
            <FileInput className="size-3.5" />
            当前输入
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs space-y-1">
          {taskEnvelope ? (
            <>
              <div className="flex gap-2">
                <span className="text-muted-foreground">taskId:</span>
                <code className="font-mono">{String(taskEnvelope.taskId ?? "—")}</code>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground">actionType:</span>
                <code className="font-mono">{String(taskEnvelope.actionType ?? "—")}</code>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground">industryId:</span>
                <code className="font-mono">{String(taskEnvelope.industryId ?? "—")}</code>
              </div>
            </>
          ) : inputContext ? (
            <pre className="text-xs font-mono whitespace-pre-wrap break-all max-h-24 overflow-y-auto">
              {JSON.stringify(inputContext, null, 2)}
            </pre>
          ) : (
            <span className="text-muted-foreground">无输入数据</span>
          )}
        </CardContent>
      </Card>

      {/* 2. 当前 AI 决策 */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs flex items-center gap-1.5 text-muted-foreground">
            <Brain className="size-3.5" />
            AI 决策
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs space-y-1">
          <div className="flex flex-wrap gap-1.5">
            {data.aiDecision?.policySnapshotVersion && (
              <Badge variant="outline" className="text-xs">
                Policy: {String(data.aiDecision.policySnapshotVersion)}
              </Badge>
            )}
            {data.aiDecision?.automationLevel && (
              <Badge variant="secondary" className="text-xs">
                {String(data.aiDecision.automationLevel)}
              </Badge>
            )}
            {data.aiDecision?.riskLevel && (
              <Badge
                variant="destructive"
                className="text-xs"
              >
                {String(data.aiDecision.riskLevel)}
              </Badge>
            )}
            {data.aiDecision?.runStatus && (
              <Badge variant="outline" className="text-xs">
                {String(data.aiDecision.runStatus)}
              </Badge>
            )}
          </div>
          {!data.aiDecision?.policySnapshotVersion && !data.aiDecision?.automationLevel && (
            <span className="text-muted-foreground">无 AI 决策数据</span>
          )}
        </CardContent>
      </Card>

      {/* 3. 当前执行证据 */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs flex items-center gap-1.5 text-muted-foreground">
            <ScrollText className="size-3.5" />
            执行证据
            {events.length > 0 && (
              <Badge variant="outline" className="text-xs ml-auto">
                {events.length} events
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs space-y-2">
          {/* ExecutionEvent stream */}
          {events.length > 0 ? (
            <div className="space-y-0.5 max-h-32 overflow-y-auto">
              {events.slice(-5).map((ev, i) => (
                <div key={i} className="flex gap-2 items-center">
                  <span
                    className={`size-1.5 rounded-full ${
                      ev.status === "completed" ? "bg-green-500" :
                      ev.status === "failed" ? "bg-red-500" :
                      "bg-yellow-500"
                    }`}
                  />
                  <code className="font-mono text-xs">{String(ev.eventType ?? "—")}</code>
                  <span className="text-muted-foreground text-xs">
                    {String(ev.timestamp ?? "")}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <span className="text-muted-foreground">无执行事件</span>
          )}

          {/* ActionReceipt completeness */}
          {receipts.length > 0 && (
            <div className="flex gap-2 items-center pt-1 border-t">
              <Badge variant="outline" className="text-xs">
                {receipts.length} receipts
              </Badge>
              {receipts.some((r) => r.outcome === "failure") && (
                <Badge variant="destructive" className="text-xs">
                  含失败回执
                </Badge>
              )}
            </div>
          )}

          {/* ExecutionSummary */}
          {summary && (
            <div className="flex gap-2 items-center pt-1 border-t">
              <Badge
                variant={summary.finalStatus === "completed" ? "default" : "destructive"}
                className="text-xs"
              >
                Summary: {String(summary.finalStatus)}
              </Badge>
              {typeof summary.eventCount === "number" && (
                <span className="text-muted-foreground text-xs">
                  {summary.eventCount} events counted
                </span>
              )}
            </div>
          )}

          {/* AuditLog traceId */}
          {auditLogs.length > 0 && (
            <div className="flex gap-2 items-center pt-1 border-t">
              <Badge variant="outline" className="text-xs">
                {auditLogs.length} audit logs
              </Badge>
              {auditLogs[0]?.traceId && (
                <code className="font-mono text-xs text-muted-foreground">
                  trace: {String(auditLogs[0].traceId).slice(0, 16)}...
                </code>
              )}
            </div>
          )}

          {/* Disconnected/degraded state */}
          {events.length === 0 && receipts.length === 0 && !summary && (
            <div className="flex items-center gap-1.5 text-yellow-600 dark:text-yellow-500">
              <AlertTriangle className="size-3" />
              <span>执行证据不完整 — 可能事件流断开或尚未执行</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. 当前人工控制点 */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs flex items-center gap-1.5 text-muted-foreground">
            <ShieldCheck className="size-3.5" />
            人工控制点
            {data.humanControl.pendingApprovals > 0 && (
              <Badge variant="destructive" className="text-xs ml-auto">
                {data.humanControl.pendingApprovals} pending
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs space-y-1">
          {checkpoints.length > 0 ? (
            <div className="space-y-1">
              {checkpoints.slice(0, 3).map((cp, i) => (
                <div key={i} className="flex flex-wrap gap-2 items-center">
                  <Badge
                    variant={
                      cp.decision === "approved" ? "default" :
                      cp.decision === "rejected" || cp.decision === "expired" ? "destructive" :
                      "secondary"
                    }
                    className="text-xs"
                  >
                    {String(cp.decision ?? "—")}
                  </Badge>
                  {cp.riskLevel && (
                    <span className="text-muted-foreground">risk: {String(cp.riskLevel)}</span>
                  )}
                  {cp.decidedBy && (
                    <span className="text-muted-foreground">by: {String(cp.decidedBy)}</span>
                  )}
                  {cp.expiresAt && (
                    <span className="text-muted-foreground">
                      expires: {new Date(String(cp.expiresAt)).toLocaleString()}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <span className="text-muted-foreground">无审批检查点</span>
          )}

          {/* Pending approval degraded state */}
          {data.humanControl.pendingApprovals > 0 && (
            <div className="flex items-center gap-1.5 text-yellow-600 dark:text-yellow-500 pt-1">
              <AlertTriangle className="size-3" />
              <span>有待审批请求 — 当前动作不可执行，需等待审批完成</span>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
