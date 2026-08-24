/**
 * PR-3 + Fix-1 — EvaluationReport 持久化服务
 *
 * 三域归属:Hermes Control Kernel(治理层)
 *
 * 把 hermes-kernel 的 `evaluateResearchReport` 产出写入 prisma.evaluationReport 表。
 * 同一 taskId + workflowRunId 的 EvaluationReport 由 orchestrator 决定是 update 还是 create。
 * (rewrite 后 evaluation 是 update 同一 reportId,便于 diff 追踪)
 *
 * Fix-1 (H1) 修复:主关联 ID (workspaceId / taskId / workflowRunId / traceId) **必须非空**;
 *                  缺失则抛错并写 AuditLog,绝不写入 "" / "default" 占位。
 * Fix-1 (H2) 修复:接收 evidencePackId,保证 EvaluationReport 可反查持久化 EvidencePack。
 * Fix-1 (H3) 修复:接收 profileId / profileVersion / packId / packVersion 结构化字段,
 *                  与 WorkflowRun / SearchReport / SearchEvidenceRecord 对齐,可 SQL 切片。
 */

import { prisma } from "@/lib/prisma"
import type { EvaluationReport, QualityIssue } from "@orrix/agent-os/event-contracts"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export interface RecordEvaluationReportInput {
  evaluation: EvaluationReport
  mergedIssues: QualityIssue[]
  /**
   * 主关联 ID（Fix-1 H1 修复：必须非空）。
   * orchestrator 必须在调用前从 ResearchRunResult / WorkflowRun / TaskEnvelope 派生。
   */
  reportId: string
  taskId: string
  workflowRunId: string
  workspaceId: string
  traceId: string
  /** Fix-1 H2:EvidencePack 持久化 ID,用于反查 receipt/evidence。 */
  evidencePackId?: string
  /** Fix-1 H3:profile metadata 结构化可查询。 */
  profileId?: string
  profileVersion?: string
  packId?: string | null
  packVersion?: string | null
}

/**
 * 主关联 ID 非空守卫 — 缺失则拒绝写入 + 写 audit `research.report.evaluation.rejected`
 */
function assertMainIdsNonEmpty(input: RecordEvaluationReportInput): void {
  const missing: string[] = []
  if (!input.workspaceId) missing.push("workspaceId")
  if (!input.taskId) missing.push("taskId")
  if (!input.workflowRunId) missing.push("workflowRunId")
  if (!input.traceId) missing.push("traceId")
  if (!input.reportId) missing.push("reportId")
  if (missing.length > 0) {
    // 同步写一条 failure audit(治理留痕:不允许 silent fallback)
    void writeAuditLog({
      actor: "system",
      action: AuditAction.RESEARCH_REPORT_QUALITY_EVALUATED, // 复用 8 节点 audit action(避免新增字符串字面量)
      targetType: "evaluation_report",
      targetId: input.reportId || "(missing)",
      workspaceId: input.workspaceId || "missing-workspace",
      riskLevel: "high",
      contextSnapshot: {
        failureReason: "evaluation_main_ids_missing",
        missingFields: missing,
      },
      detail: `EvaluationReport 写入被拒绝：主关联 ID 缺失: ${missing.join(", ")}`,
      workflowRunId: input.workflowRunId || undefined,
      traceId: input.traceId || undefined,
    })
    throw new Error(
      `[recordEvaluationReport] 主关联 ID 非空校验失败: ${missing.join(", ")}`,
    )
  }
}

export async function recordEvaluationReport(
  input: RecordEvaluationReportInput,
): Promise<{ reportId: string }> {
  // H1 Fix-1:主关联 ID 必须非空,绝不 fallback 为 "" / "default"
  assertMainIdsNonEmpty(input)
  const { evaluation, mergedIssues } = input
  const reportId = input.reportId || evaluation.reportId

  // 数值与枚举类型对齐 prisma
  const score = Number.isFinite(evaluation.metrics?.successRate ?? 0)
    ? Math.round((evaluation.metrics?.successRate ?? 0) * 100)
    : 0
  const status = evaluation.status

  // 持久化:EvaluationReport.issues 是 Json 字段
  // 我们将 orchestrator 合并后的 mergedIssues 写入(包含 LLM + deterministic)
  const data = {
    reportId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    workspaceId: input.workspaceId,
    evidencePackId: input.evidencePackId ?? null,
    profileId: input.profileId ?? null,
    profileVersion: input.profileVersion ?? null,
    packId: input.packId ?? null,
    packVersion: input.packVersion ?? null,
    score,
    status,
    issues: mergedIssues,
    summaryMd: evaluation.reportMd ?? null,
    analysis: {
      provider: evaluation.analysis?.provider ?? null,
      model: evaluation.analysis?.model ?? null,
      durationSeconds: evaluation.analysis?.durationSeconds ?? 0,
      // 原始 trigger / metrics 同步
      trigger: evaluation.trigger ?? null,
      metrics: evaluation.metrics ?? null,
      // H3:profile metadata 同步进 analysis(便于 LLM 审计回溯)
      profileResolution: {
        profileId: input.profileId ?? null,
        profileVersion: input.profileVersion ?? null,
        packId: input.packId ?? null,
        packVersion: input.packVersion ?? null,
      },
    },
  }

  // upsert by reportId;issues / analysis are Json columns, pass as Prisma.InputJsonValue
  const upserted = await prisma.evaluationReport.upsert({
    where: { reportId },
    create: {
      reportId: data.reportId,
      taskId: data.taskId,
      workflowRunId: data.workflowRunId,
      workspaceId: data.workspaceId,
      evidencePackId: data.evidencePackId,
      profileId: data.profileId,
      profileVersion: data.profileVersion,
      packId: data.packId,
      packVersion: data.packVersion,
      score: data.score,
      status: data.status ?? "needs-review",
      issues: data.issues as unknown as Parameters<typeof prisma.evaluationReport.upsert>[0]["create"]["issues"],
      summaryMd: data.summaryMd,
      analysis: data.analysis as unknown as Parameters<typeof prisma.evaluationReport.upsert>[0]["create"]["analysis"],
    },
    update: {
      score: data.score,
      status: data.status ?? "needs-review",
      issues: data.issues as unknown as Parameters<typeof prisma.evaluationReport.upsert>[0]["update"]["issues"],
      summaryMd: data.summaryMd,
      analysis: data.analysis as unknown as Parameters<typeof prisma.evaluationReport.upsert>[0]["update"]["analysis"],
      evidencePackId: data.evidencePackId,
      profileId: data.profileId,
      profileVersion: data.profileVersion,
      packId: data.packId,
      packVersion: data.packVersion,
    },
  })

  return { reportId: upserted.reportId }
}