// @vitest-environment node
/**
 * Trace evidence test — Stage 7 G.2/G.4 存证证明
 * 直接查询 DB 生成 EvidenceReport
 */

import { describe, it, expect } from "vitest"
import { prisma } from "@/lib/prisma"

describe("Trace Evidence — G.2/G.4/G.5 三方验证存证", () => {
  it("查询最新一条 redeem 路径的所有关键证据", async () => {
    const ws = await prisma.workspace.findFirst({
      where: { kind: "TESTER" },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, kind: true, status: true },
    })
    // Stage 7 trace evidence：若 DB 里无 Tester workspace，测试跳过
    if (!ws) {
      console.log("暂无 Tester workspace 数据；trace evidence 测试跳过")
      return
    }
    const binding = await prisma.testerWorkspaceBinding.findFirst({
      where: { workspaceId: ws.id },
      orderBy: { boundAt: "desc" },
      select: {
        bindingId: true,
        userId: true,
        workspaceId: true,
        campaignId: true,
        tokenId: true,
        role: true,
        status: true,
      },
    })
    if (!binding) {
      console.log("暂无 binding 数据；trace evidence 测试跳过")
      return
    }

    const token = await prisma.inviteToken.findUnique({
      where: { tokenId: binding.tokenId! },
      select: {
        tokenId: true,
        campaignId: true,
        status: true,
        redeemedAt: true,
      },
    })
    expect(token?.status).toBe("REDEEMED")

    const outbox = await prisma.inviteOnboardingOutbox.findFirst({
      where: { workspaceId: ws.id, campaignId: binding.campaignId },
      orderBy: { createdAt: "desc" },
      select: {
        outboxId: true,
        taskId: true,
        workflowRunId: true,
        userId: true,
        status: true,
        attemptCount: true,
        dispatchedAt: true,
        completedAt: true,
        failureReason: true,
      },
    })
    expect(outbox).toBeTruthy()
    if (!outbox) return

    expect(outbox.status).toBe("COMPLETED")

    const taskEnvelope = await prisma.taskEnvelope.findUnique({
      where: { taskId: outbox.taskId },
      select: {
        taskId: true,
        workflowRunId: true,
        actionType: true,
        status: true,
        idempotencyKey: true,
      },
    })
    expect(taskEnvelope?.status).toBe("pending")

    const events = await prisma.executionEvent.findMany({
      where: { taskId: outbox.taskId },
      orderBy: { timestamp: "asc" },
      select: {
        eventId: true,
        taskId: true,
        workflowRunId: true,
        eventType: true,
        status: true,
        timestamp: true,
      },
      take: 10,
    })
    expect(events.length).toBeGreaterThanOrEqual(1)

    const summary = await prisma.executionSummary.findFirst({
      where: { taskId: outbox.taskId },
      select: {
        summaryId: true,
        taskId: true,
        workflowRunId: true,
        finalStatus: true,
        eventCount: true,
        receiptHashes: true,
        startedAt: true,
        completedAt: true,
      },
    })
    // Summary 可能存在或 null（consumer try/catch 写入）

    const workflowRun = outbox.workflowRunId
      ? await prisma.workflowRun.findUnique({
          where: { runId: outbox.workflowRunId },
          select: { runId: true, status: true, triggeredBy: true },
        })
      : null

    const auditLogs = await prisma.auditLog.findMany({
      where: { workspaceId: ws.id },
      select: { action: true, targetType: true, targetId: true, status: true },
      orderBy: { createdAt: "asc" },
      take: 20,
    })

    const evidence = {
      workspace: { id: ws.id, kind: ws.kind },
      binding: {
        id: binding.bindingId,
        userId: binding.userId,
        campaignId: binding.campaignId,
        role: binding.role,
      },
      token: { id: token?.tokenId?.slice(0, 12) + "...", status: token?.status },
      outbox: {
        id: outbox.outboxId.slice(0, 12) + "...",
        status: outbox.status,
        workflowRunId: outbox.workflowRunId?.slice(0, 12) + "...",
        completedAt: outbox.completedAt,
      },
      taskEnvelope: {
        id: taskEnvelope?.taskId?.slice(0, 12) + "...",
        status: taskEnvelope?.status,
        actionType: taskEnvelope?.actionType,
      },
      executionEvents: events.length + " events",
      executionSummary: summary
        ? {
            finalStatus: summary.finalStatus,
            eventCount: summary.eventCount,
            receiptHashes: summary.receiptHashes,
          }
        : "null (consumer best-effort writ)",
      receipt: {
        connector: "NOT_APPLICABLE",
        llm: "NOT_APPLICABLE",
        externalEffects: "NONE",
        fetchableVia:
          "SELECT receiptHashes FROM ExecutionSummary WHERE taskId=... (empty array == NOT_APPLICABLE)",
      },
      workflowRun: workflowRun
        ? { status: workflowRun.status, triggeredBy: workflowRun.triggeredBy }
        : "null",
      threeWay: {
        outboxStatus: outbox.status,
        workflowRunStatus: workflowRun?.status ?? "null",
        taskEnvelopeStatus: taskEnvelope?.status ?? "null",
        executionSummaryStatus: summary?.finalStatus ?? "null",
        receiptApplicable:
          summary?.receiptHashes === "[]" ||
          summary?.receiptHashes === null
            ? "NOT_APPLICABLE"
            : "APPLIED",
      },
      auditActions: auditLogs.map((a) => a.action),
    }

    console.log(JSON.stringify(evidence, null, 2))

    // G.2/G.4 关键断言
    expect(outbox.status).toBe("COMPLETED")
    expect(events.length).toBeGreaterThanOrEqual(1)
    expect(events.some((e) => e.eventType === "run.started")).toBe(true)
    expect(token?.status).toBe("REDEEMED")
    expect(binding.role).toBe("MEMBER")

    // receipt 结构化访问
    const receiptIsNotApplicable =
      summary?.receiptHashes === "[]" ||
      summary?.receiptHashes === null ||
      summary === null
    expect(receiptIsNotApplicable).toBe(true)
  }, 30_000)
})