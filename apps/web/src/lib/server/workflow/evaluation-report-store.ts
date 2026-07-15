/**
 * PR-3 — EvaluationReport 持久化服务
 *
 * 三域归属：Hermes Control Kernel（治理层）
 *
 * 把 hermes-kernel 的 `evaluateResearchReport` 产出写入 prisma.evaluationReport 表。
 * 同一 taskId + workflowRunId 的 EvaluationReport 由 orchestrator 决定是 update 还是 create。
 * (rewrite 后 evaluation 是 update 同一 reportId,便于 diff 追踪)
 */

import { prisma } from "@/lib/prisma"
import type { EvaluationReport, QualityIssue } from "@hermesclaw/event-contracts"

export interface RecordEvaluationReportInput {
  evaluation: EvaluationReport
  mergedIssues: QualityIssue[]
}

export async function recordEvaluationReport(
  input: RecordEvaluationReportInput,
): Promise<{ reportId: string }> {
  const { evaluation, mergedIssues } = input
  const reportId = evaluation.reportId

  // 数值与枚举类型对齐 prisma
  const score = Number.isFinite(evaluation.metrics?.successRate ?? 0)
    ? Math.round((evaluation.metrics?.successRate ?? 0) * 100)
    : 0
  const status = evaluation.status

  // 持久化:在 schema.prisma 中,EvaluationReport.issues 是 Json 字段
  // 我们将 orchestrator 合并后的 mergedIssues 写入(包含 LLM + deterministic)
  const data = {
    reportId,
    taskId: evaluation.analysis ? "" : "", // 需 orchestrator 注入 workspaceId + taskId + workflowRunId
    workflowRunId: "",
    workspaceId: "default",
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
    },
  })

  return { reportId: upserted.reportId }
}
