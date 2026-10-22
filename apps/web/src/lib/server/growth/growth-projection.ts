/**
 * Growth Pack 投影服务（CC-3）——GrowthRunProjection 查询（只读，UI 投影层）
 *
 * 复用既有 Runtime Contract（WorkflowRun / ApprovalCheckpoint / ActionReceipt），
 * 不新建影子表。投影字段（approvalStatus/eventStreamStatus/receiptCompleteness）
 * 为 UI 派生态，不进契约（ADR-001 D2/D6）。
 */
import { prisma } from "@/lib/prisma"

/** WorkflowRun.status → ExecutionStatus 投影映射 */
function mapEventStreamStatus(status: string): string {
  const map: Record<string, string> = {
    pending: "started",
    running: "progress",
    waiting: "progress",
    completed: "completed",
    failed: "failed",
    cancelled: "cancelled",
  }
  return map[status] ?? status
}

/** 判定回执是否 SIMULATED（response.simulated=true，ADR-001 D6 投影层标记） */
function isSimulated(receipt: { response: unknown }): boolean {
  const resp = receipt.response as Record<string, unknown> | null | undefined
  return resp?.simulated === true
}

export async function getGrowthRunProjection(workspaceId: string, workflowRunId: string) {
  const run = await prisma.workflowRun.findFirst({
    where: { workspaceId, runId: workflowRunId },
  })
  if (!run) return null

  const [checkpoints, receipts] = await Promise.all([
    prisma.approvalCheckpoint.findMany({
      where: { workspaceId, workflowRunId },
      orderBy: { createdAt: "desc" },
    }),
    prisma.actionReceipt.findMany({ where: { workspaceId, workflowRunId } }),
  ])

  const latestCheckpoint = checkpoints[0]
  const receiptCount = receipts.length

  // F3 修复：SIMULATED 回执不计入真实成功。分离真实回执，全模拟 → SIMULATED 态。
  const realReceipts = receipts.filter((r) => !isSimulated(r))
  const realFailureCount = realReceipts.filter((r) => r.outcome === "failure").length
  const simulatedCount = receipts.length - realReceipts.length

  return {
    taskId: (run.inputContext as Record<string, unknown> | null)?.taskId ?? run.envelopeSnapshot ?? run.runId,
    workflowRunId: run.runId,
    industryId: "foreign-trade",
    scenario: "OUTBOUND",
    stage: run.status,
    automationLevel: "L3",
    riskLevel: "high",
    approvalStatus: latestCheckpoint?.decision ?? "pending",
    eventStreamStatus: mapEventStreamStatus(run.status),
    receiptCompleteness:
      receiptCount === 0
        ? "NOT_REQUIRED"
        : realReceipts.length === 0
          ? "SIMULATED" // 仅有模拟回执，非真实成功
          : realFailureCount > 0
            ? "INCOMPLETE"
            : "COMPLETE",
    auditTraceId: run.envelopeSnapshot ?? run.runId,
    evidenceRefs: [],
    humanControl: latestCheckpoint
      ? { checkpointId: latestCheckpoint.checkpointId }
      : {},
  }
}
