/**
 * PR-3 — research-report-persist
 *
 * 把 hermes-kernel 的 ResearchReportBodyV2 + ResearchReportMetadata 落库到 prisma.searchReport。
 * 复用 PR-1 /api/search/reports 的 V2 落库模式(避免重复 auditedWrite + actor 注入)。
 *
 * 与 HTTP POST 路由的区别:
 *  - 不走 withRBAC(由 orchestrator 在 workspaceId 隔离上下文里调)
 *  - 直接 prisma.searchReport.create
 *  - audit 经 orchestrator.writeAudit 统一调度(避免重复写 audit)
 *  - 返回纯 { reportId, title }
 */

import { prisma } from "@/lib/prisma"
import { auditedWrite } from "@/lib/server/audited-write"
import { AuditAction, type ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts"

export interface ResearchReportMetadata {
  schemaVersion: "2.0"
  workflowRunId: string
  traceId: string
  reportRevision: string
  promptVersion: string
  quality: ResearchReportBodyV2["quality"]
  presentationStatus: "draft" | "published" | "degraded" | "withdrawn"
  rewriteCount: number
  previousRevisionId?: string
}

export interface SaveSearchReportV2Input {
  report: ResearchReportBodyV2
  metadata: ResearchReportMetadata
  previousRevisionId?: string
  workspaceId: string
  taskId: string
  traceId: string
  actor: string
}

export async function saveSearchReportV2(
  input: SaveSearchReportV2Input,
): Promise<{ reportId: string; title: string }> {
  const { report, metadata, previousRevisionId, workspaceId, taskId, traceId, actor } = input
  const reportId = `rpt-${crypto.randomUUID()}`
  const sourceUrls = JSON.stringify(report.sources.map((s) => s.url))

  const written = await auditedWrite(
    {
      actor,
      action: AuditAction.RESEARCH_REPORT_PERSISTED,
      targetType: "search_report",
      targetId: reportId,
      workspaceId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "user",
      workflowRunId: metadata.workflowRunId,
      traceId,
      detail: `V2 研究报告「${report.title}」 (PR-3 workflow 落库)`,
      contextSnapshot: {
        schemaVersion: "2.0",
        schemaSource: "v2",
        reportRevision: metadata.reportRevision,
        promptVersion: metadata.promptVersion,
        qualityStatus: metadata.quality.status,
        rewriteCount: metadata.rewriteCount,
        sourceCount: report.sources.length,
      },
      // createAuditEntry 内部已 status="pending"，无需在此覆盖
    },
    async () => {
      return await prisma.searchReport.create({
        data: {
          id: reportId,
          workspaceId,
          ownerUserId: actor === "system" ? "anonymous" : actor,
          title: report.title,
          bodyJson: JSON.stringify(report),
          sourceUrls,
          taskId,
          messageId: null,
          schemaVersion: "2.0",
          workflowRunId: metadata.workflowRunId,
          traceId,
          reportRevision: metadata.reportRevision,
          promptVersion: metadata.promptVersion,
          qualityJson: (metadata.quality as unknown as object) ?? undefined,
          presentationStatus: metadata.presentationStatus,
          previousRevisionId: previousRevisionId ?? null,
        },
      })
    },
    {
      onSuccess: (result) => ({
        detail: `V2 研究报告「${result.title}」落库 (PR-3)`,
      }),
    },
  )

  return { reportId: (written as { id: string }).id, title: (written as { title: string }).title }
}
