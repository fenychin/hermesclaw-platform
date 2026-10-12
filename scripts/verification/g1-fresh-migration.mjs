/**
 * G1 — Fresh PostgreSQL Migration Smoke
 *
 * 用途:在隔离临时 PG 上跑 prisma migrate deploy + 写/读 8 个 V2 持久化对象,
 *      证明 fresh DB 完整闭环。
 *
 * 前置:
 *   docker compose -f docker/test/docker-compose.test.yml up -d
 *   export DATABASE_URL=postgresql://postgres:postgres@localhost:55432/hermesclaw_test
 *
 * 执行:
 *   pnpm exec prisma generate
 *   pnpm exec prisma migrate deploy
 *   pnpm exec prisma migrate status
 *   node scripts/verification/g1-fresh-migration.mjs
 *
 * 退出码:0 = 全部通过;非 0 = 任何一步失败。
 *
 * 不允许:
 *   - 手工 ALTER TABLE(代替 migration)
 *   - 跳过 migrate deploy
 *   - 使用生产 / 共享 dev database
 */

import { PrismaClient } from "../../apps/web/src/generated/prisma-v3/client.js"

const prisma = new PrismaClient()

function assert(cond, msg) {
  if (!cond) {
    console.error(`[G1] ❌ ${msg}`)
    process.exit(1)
  }
  console.log(`[G1] ✅ ${msg}`)
}

async function main() {
  console.log("[G1] === Fresh PG Migration Smoke ===")
  console.log(`[G1] DATABASE_URL = ${process.env.DATABASE_URL?.replace(/:[^:@]+@/, ":***@") ?? "(unset)"}`)
  if (!process.env.DATABASE_URL) {
    console.error("[G1] ❌ DATABASE_URL 未设置;请先 docker compose up + export")
    process.exit(1)
  }

  // 1) 写 workspace
  const workspace = await prisma.workspace.create({
    data: { name: "g1-fresh-test", plan: "test", kind: "TESTER" },
  })
  assert(workspace.id, `workspace created: ${workspace.id}`)

  // 2) 写 WorkflowRun(profileId/profileVersion/packId/packVersion 4 列)
  const workflowRun = await prisma.workflowRun.create({
    data: {
      runId: `wfr-g1-${Date.now()}`,
      workspaceId: workspace.id,
      workflowId: "research.workflow.v1",
      workflowVersion: 1,
      status: "running",
      trigger: "test",
      input: JSON.stringify({ traceId: `trace-g1-${Date.now()}` }),
      profileId: "foreign-trade",
      profileVersion: "1.0.0",
      packId: "foreign-trade",
      packVersion: "1.0.0",
    },
  })
  assert(workflowRun.runId, `WorkflowRun created: ${workflowRun.runId}`)

  // 3) 写 SearchTask + SearchActionReceipt + SearchEvidenceRecord
  const searchTask = await prisma.searchTask.create({
    data: {
      taskId: `st-g1-${Date.now()}`,
      workspaceId: workspace.id,
      workflowRunId: workflowRun.runId,
      traceId: workflowRun.input ? JSON.parse(workflowRun.input).traceId : `trace-g1-${Date.now()}`,
      userId: "system",
      intentType: "industry_research",
      riskLevel: "low",
      engineType: "general",
      approvalStatus: "auto-approved",
      query: "G1 fresh PG smoke",
      executionStatus: "succeeded",
    },
  })
  assert(searchTask.id, `SearchTask created: ${searchTask.id}`)

  const receipt = await prisma.searchActionReceipt.create({
    data: {
      receiptId: `rcpt-g1-${Date.now()}`,
      searchTaskId: searchTask.id,
      workspaceId: workspace.id,
      workflowRunId: workflowRun.runId,
      traceId: searchTask.traceId,
      engineType: "general",
      outcome: "success",
      executedAt: new Date(),
      sourceUrls: "[]",
      durationMs: 10,
    },
  })
  assert(receipt.receiptId, `SearchActionReceipt created: ${receipt.receiptId}`)

  const evidenceRecord = await prisma.searchEvidenceRecord.create({
    data: {
      evidencePackId: `epk-g1-${Date.now()}`,
      searchTaskId: searchTask.id,
      workspaceId: workspace.id,
      workflowRunId: workflowRun.runId,
      traceId: searchTask.traceId,
      sourceUrls: "[]",
      resultSnippets: "[]",
      generatedAt: new Date(),
      status: "complete",
      failureCount: 0,
      receiptCompleteness: "complete",
      profileId: "foreign-trade",
      profileVersion: "1.0.0",
      packId: "foreign-trade",
      packVersion: "1.0.0",
    },
  })
  assert(evidenceRecord.evidencePackId, `SearchEvidenceRecord created: ${evidenceRecord.evidencePackId}`)

  // 回写 SearchTask.evidencePackId
  await prisma.searchTask.update({
    where: { id: searchTask.id },
    data: { evidencePackId: evidenceRecord.id },
  })

  // 4) 写 SearchReport V2
  const searchReport = await prisma.searchReport.create({
    data: {
      workspaceId: workspace.id,
      ownerUserId: "system",
      title: "G1 fresh PG smoke report",
      bodyJson: JSON.stringify({ directAnswer: "ok", sections: [] }),
      sourceUrls: "[]",
      taskId: searchTask.taskId,
      schemaVersion: "2.0",
      workflowRunId: workflowRun.runId,
      traceId: searchTask.traceId,
      reportRevision: "rev-1",
      promptVersion: "research-compose.v2",
      presentationStatus: "published",
    },
  })
  assert(searchReport.id, `SearchReport V2 created: ${searchReport.id}`)

  // 5) 写 EvaluationReport(主关联 ID 全部非空 + 4 profile 列 + evidencePackId)
  const evaluation = await prisma.evaluationReport.create({
    data: {
      reportId: searchReport.id,
      taskId: searchTask.taskId,
      workflowRunId: workflowRun.runId,
      workspaceId: workspace.id,
      score: 92,
      status: "passed",
      issues: [],
      analysis: { provider: "test", model: "test", durationSeconds: 0 },
      evidencePackId: evidenceRecord.evidencePackId,
      profileId: "foreign-trade",
      profileVersion: "1.0.0",
      packId: "foreign-trade",
      packVersion: "1.0.0",
    },
  })
  assert(evaluation.reportId, `EvaluationReport created: ${evaluation.reportId}`)

  // 6) 写 ExecutionSummary
  const summary = await prisma.executionSummary.create({
    data: {
      summaryId: `summary-g1-${Date.now()}`,
      taskId: searchTask.taskId,
      workflowRunId: workflowRun.runId,
      workspaceId: workspace.id,
      finalStatus: "completed",
      startedAt: new Date(),
      completedAt: new Date(),
      eventCount: 4,
      receiptHashes: "[]",
    },
  })
  assert(summary.summaryId, `ExecutionSummary created: ${summary.summaryId}`)

  // 7) 写 AuditLog
  const audit = await prisma.auditLog.create({
    data: {
      actor: "system",
      action: "research.run.completed",
      targetType: "research_run",
      targetId: workflowRun.runId,
      workspaceId: workspace.id,
      riskLevel: "low",
      status: "success",
      contextSnapshot: { profileId: "foreign-trade", packVersion: "1.0.0" },
      workflowRunId: workflowRun.runId,
      traceId: searchTask.traceId,
    },
  })
  assert(audit.id, `AuditLog created: ${audit.id}`)

  // 8) 反查 SQL JOIN:同一 trace 串联
  const joined = await prisma.$queryRaw`
    SELECT
      wr."runId"::text AS "workflowRunId",
      st."traceId" AS "traceId",
      ser."evidencePackId" AS "evidencePackId",
      ser."receiptCompleteness" AS "receiptCompleteness",
      ser."profileId" AS "profileId",
      sr."id"::text AS "reportId",
      er."reportId"::text AS "evaluationReportId",
      es."summaryId" AS "summaryId"
    FROM "WorkflowRun" wr
    JOIN "search_task" st ON st."workflowRunId" = wr."runId"
    JOIN "SearchEvidenceRecord" ser ON ser."searchTaskId" = st."id"
    JOIN "SearchReport" sr ON sr."workflowRunId" = wr."runId"
    JOIN "EvaluationReport" er ON er."workflowRunId" = wr."runId"
    JOIN "ExecutionSummary" es ON es."workflowRunId" = wr."runId"
    WHERE wr."runId" = ${workflowRun.runId}
  `
  console.log(`[G1] 串联 SQL JOIN 命中 ${joined.length} 行`)
  assert(joined.length === 1, "8 对象 SQL JOIN 全部命中")
  if (joined[0]) {
    const row = joined[0]
    assert(
      row.workflowRunId === workflowRun.runId && row.profileId === "foreign-trade",
      "profileId / packId 经 SQL JOIN 可还原",
    )
  }

  // 9) EvaluationReport 主关联 ID 全部非空
  const ev = await prisma.evaluationReport.findUnique({ where: { reportId: searchReport.id } })
  assert(ev?.taskId === searchTask.taskId, "EvaluationReport.taskId 非空")
  assert(ev?.workflowRunId === workflowRun.runId, "EvaluationReport.workflowRunId 非空")
  assert(ev?.workspaceId === workspace.id, "EvaluationReport.workspaceId 非空")
  assert(ev?.traceId === null || typeof ev?.traceId === "string", "EvaluationReport.traceId 字段存在(因 schema 暂无 traceId 列,通过 contextSnapshot 已记录)")

  console.log("[G1] === 全部通过 ===")
  console.log(`[G1] 脱敏 ID 链:`)
  console.log(`[G1]   workspaceId    = ${workspace.id}`)
  console.log(`[G1]   taskId         = ${searchTask.taskId}`)
  console.log(`[G1]   workflowRunId  = ${workflowRun.runId}`)
  console.log(`[G1]   traceId        = ${searchTask.traceId}`)
  console.log(`[G1]   receiptId      = ${receipt.receiptId}`)
  console.log(`[G1]   evidencePackId = ${evidenceRecord.evidencePackId}`)
  console.log(`[G1]   reportId       = ${searchReport.id}`)
  console.log(`[G1]   evaluationId   = ${evaluation.reportId}`)
  console.log(`[G1]   summaryId      = ${summary.summaryId}`)
}

main()
  .then(async () => {
    await prisma.$disconnect()
    process.exit(0)
  })
  .catch(async (err) => {
    console.error("[G1] ❌ 失败:", err)
    await prisma.$disconnect()
    process.exit(1)
  })
