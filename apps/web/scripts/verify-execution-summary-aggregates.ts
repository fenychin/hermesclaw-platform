/**
 * 任务3.2 验证：ExecutionSummary.eventCount / receiptHashes 真实计算
 */
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@/generated/prisma-v3/client"
import {
  computeExecutionSummaryAggregates,
  storeExecutionSummary,
} from "@/lib/server/execution-summary-store"

async function main() {
  const url = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw"
  const pool = new Pool({ connectionString: url, max: 5 })
  const adapter = new PrismaPg(pool)
  const prisma = new PrismaClient({ adapter })

  // 清理逻辑放到 finally 块，确保即使验证失败也清理测试数据，
  // 避免脏数据永久残留在生产 DB（v3.42.05 教训：脏数据污染会让
  // "真实调用路径" 和 "测试残留" 难以区分，导致后续诊断误判）
  let cleanupNeeded = false
  let cleanupWsId = ""
  try {
    const wsId = "diag-summary-" + Date.now()
    cleanupWsId = wsId
    cleanupNeeded = true
    const runId = "diag-run-" + Date.now()
    const taskId = "diag-task-" + Date.now()
    const wfId = "diag-wf-" + Date.now()
    await prisma.workspace.create({
      data: { id: wsId, name: "diag", plan: "free", automationLevel: "L2", status: "active" },
    })
    await prisma.workflow.create({
      data: {
        id: wfId,
        workspaceId: wsId,
        name: "diag-wf",
        description: "diagnostic workflow",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    })
    await prisma.workflowRun.create({
      data: {
        runId,
        workspaceId: wsId,
        workflowId: wfId,
        status: "completed",
        startedAt: new Date(Date.now() - 60_000),
        completedAt: new Date(),
      },
    })

    // 准备 4 个 StepRun
    for (let i = 0; i < 4; i++) {
      await prisma.stepRun.create({
        data: {
          stepId: `step-${runId}-${i}`,
          runId,
          workspaceId: wsId,
          nodeId: `node-${i}`,
          nodeType: "agent-call",
          status: i === 3 ? "failed" : "completed",
          startedAt: new Date(),
          completedAt: new Date(),
        },
      })
    }

    // 准备 3 个 ActionReceipt（其中一个 receiptHash=null，另一个 receiptHash 重复用于验证去重）
    const hash1 = "hash-diag-aaaa1111"
    const hash2 = "hash-diag-bbbb2222"
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-1-${runId}`,
        receiptHash: hash1,
        taskId,
        workflowRunId: runId,
        connectorId: "smtp-send",
        idempotencyKey: `idem-1-${runId}`,
        outcome: "success",
        executedAt: new Date(),
        workspaceId: wsId,
        response: { ok: true } as any,
      },
    })
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-2-${runId}`,
        receiptHash: hash2,
        taskId,
        workflowRunId: runId,
        connectorId: "smtp-send",
        idempotencyKey: `idem-2-${runId}`,
        outcome: "success",
        executedAt: new Date(),
        workspaceId: wsId,
        response: { ok: true } as any,
      },
    })
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-3-${runId}`,
        receiptHash: null, // 应该被过滤
        taskId,
        workflowRunId: runId,
        connectorId: "smtp-send",
        idempotencyKey: `idem-3-${runId}`,
        outcome: "success",
        executedAt: new Date(),
        workspaceId: wsId,
        response: { ok: true } as any,
      },
    })
    // 重复 receiptHash（验证去重）
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-4-${runId}`,
        receiptHash: hash1,
        taskId,
        workflowRunId: runId,
        connectorId: "smtp-send",
        idempotencyKey: `idem-4-${runId}`,
        outcome: "success",
        executedAt: new Date(),
        workspaceId: wsId,
        response: { ok: true } as any,
      },
    })

    // ── 验证 1: computeExecutionSummaryAggregates ──
    console.log("\n=== 验证 1: computeExecutionSummaryAggregates ===")
    const agg = await computeExecutionSummaryAggregates(wsId, runId)
    console.log("aggregates =", agg)
    if (agg.eventCount !== 4) throw new Error(`eventCount 应为 4，实际 ${agg.eventCount}`)
    if (agg.receiptHashes.length !== 2) throw new Error(`receiptHashes 应去重为 2，实际 ${agg.receiptHashes.length}`)
    if (!agg.receiptHashes.includes(hash1) || !agg.receiptHashes.includes(hash2)) {
      throw new Error("receiptHashes 内容不符")
    }
    console.log("✅ eventCount=4, receiptHashes 去重后=2, null 过滤正确")

    // ── 验证 2: storeExecutionSummary 真实写入 + 回读 ──
    console.log("\n=== 验证 2: storeExecutionSummary + DB 回读 ===")
    const summaryId = `sum-${runId}`
    await storeExecutionSummary({
      summaryId,
      taskId,
      workflowRunId: runId,
      workspaceId: wsId,
      finalStatus: "completed",
      startedAt: new Date(Date.now() - 60_000),
      completedAt: new Date(),
      eventCount: agg.eventCount,
      receiptHashes: agg.receiptHashes,
      version: "1.0.0",
    })

    const back = await prisma.executionSummary.findUnique({ where: { summaryId } })
    console.log("summaryId =", back?.summaryId)
    console.log("eventCount =", back?.eventCount)
    console.log("receiptHashes =", back?.receiptHashes)
    if (back?.eventCount !== 4) throw new Error("DB 中 eventCount 应为 4")
    const dbHashes = JSON.parse(back?.receiptHashes ?? "[]") as string[]
    if (dbHashes.length !== 2) throw new Error("DB 中 receiptHashes 应为 2（去重）")
    console.log("✅ DB 回读 eventCount=4, receiptHashes=2（去重后）")

    // ── 验证 3: 空 runId → eventCount=0, receiptHashes=[]（降级路径）──
    console.log("\n=== 验证 3: 空 runId 降级路径 ===")
    const empty = await computeExecutionSummaryAggregates(wsId, "no-such-run-id")
    console.log("empty =", empty)
    if (empty.eventCount !== 0 || empty.receiptHashes.length !== 0) {
      throw new Error("空 runId 应返回 0/[]")
    }
    console.log("✅ 降级路径正确")

    // 清理逻辑已移至 finally 块（见下方）
  console.log("\n=== 任务3.2 全部通过 ===")
  } catch (e: any) {
    console.error("❌ 失败：", e.message)
    process.exit(1)
  } finally {
    await prisma.$disconnect()
    await pool.end()
    if (cleanupNeeded && cleanupWsId) {
      try {
        const cleanupUrl = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw"
        const cleanupPool = new Pool({ connectionString: cleanupUrl, max: 2 })
        const cleanupAdapter = new PrismaPg(cleanupPool)
        const cleanupPrisma = new PrismaClient({ adapter: cleanupAdapter })
        await cleanupPrisma.executionSummary.deleteMany({ where: { workspaceId: cleanupWsId } })
        await cleanupPrisma.actionReceipt.deleteMany({ where: { workspaceId: cleanupWsId } })
        await cleanupPrisma.stepRun.deleteMany({ where: { workspaceId: cleanupWsId } })
        await cleanupPrisma.workflowRun.deleteMany({ where: { workspaceId: cleanupWsId } })
        await cleanupPrisma.workflow.deleteMany({ where: { workspaceId: cleanupWsId } })
        await cleanupPrisma.workspace.deleteMany({ where: { id: cleanupWsId } })
        await cleanupPrisma.$disconnect()
        await cleanupPool.end()
        console.log(`[finally-cleanup] 已清理 ${cleanupWsId} 的测试数据`)
      } catch (cleanupErr: any) {
        console.error(`[finally-cleanup] 清理失败 (${cleanupWsId}):`, cleanupErr.message)
      }
    }
  }
}
main()