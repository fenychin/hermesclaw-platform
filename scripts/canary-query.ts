import { prisma } from "../apps/web/src/lib/prisma";

async function main() {
  const wfr = process.argv[2] || "wfr-f21dfd8e-4370-4435-85b7-85a03e84336c";
  console.log("=== WorkflowRun (ORM) ===");
  const wr = await prisma.workflowRun.findUnique({ where: { runId: wfr }, select: { runId: true, status: true, errorMessage: true } });
  console.log(JSON.stringify(wr));
  console.log("\n=== WorkflowRun (Raw SQL) ===");
  const wrRaw = await prisma.$queryRawUnsafe("SELECT run_id, status, error_message FROM workflow_runs WHERE run_id = $1", wfr) as any[];
  console.log(JSON.stringify(wrRaw));

  console.log("\n=== ActionReceipt ===");
  const ar = await prisma.actionReceipt.findFirst({ where: { workflowRunId: wfr }, select: { receiptId: true, receiptHash: true, outcome: true, failureReason: true, errorCode: true, response: true, durationMs: true, traceId: true } });
  console.log(JSON.stringify(ar));

  console.log("\n=== ExecutionSummary ===");
  const es = await prisma.executionSummary.findFirst({ where: { workflowRunId: wfr }, select: { summaryId: true, finalStatus: true, eventCount: true, error: true } });
  console.log(JSON.stringify(es));

  console.log("\n=== ExecutionEvents ===");
  const evts = await prisma.executionEvent.findMany({ where: { workflowRunId: wfr }, select: { eventType: true, status: true, timestamp: true, receiptHash: true }, orderBy: { timestamp: "asc" } });
  console.log(JSON.stringify(evts));

  console.log("\n=== SearchActionReceipt ===");
  const sar = await prisma.searchActionReceipt.findFirst({ where: { workflowRunId: wfr }, select: { receiptId: true, outcome: true, accessMode: true, failureReason: true } });
  console.log(JSON.stringify(sar));

  console.log("\n=== AuditLogs ===");
  const audits = await prisma.auditLog.findMany({ where: { workflowRunId: wfr }, select: { action: true, riskLevel: true, contextSnapshot: true }, orderBy: { createdAt: "asc" } });
  console.log(JSON.stringify(audits));
}

main().then(() => { prisma.$disconnect(); process.exit(0); }).catch(e => { console.error(e); prisma.$disconnect(); process.exit(1); });