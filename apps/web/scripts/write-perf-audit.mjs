/**
 * F2 — 写 1 条 PERF_OPTIMIZATION_START 审计到 dev DB
 *
 * 触发：用户已批（"执行 F2"）
 * 目的：批次 1 治理闭环第一步（§8.1 强审计 + §7 闭环要求）
 * 一次性脚本，跑完留作批次 6 强审批候选
 *
 * 字段映射（createAuditEntry 等价）：
 * - actor: "system"（自动批，非用户触发）
 * - action: AuditAction.PERF_OPTIMIZATION_START ("performance.optimization.start")
 * - targetType: "perf_batch"
 * - targetId: "batch-1-rerender"
 * - workspaceId: "default"（dev 默认 workspace）
 * - riskLevel: "low"
 * - automationLevel: "L2"
 * - triggeredBy: "system"
 * - workflowRunId: "perf-batch-1-rerender-<ts>"
 * - traceId: "perf-trace-batch-1-<ts>"
 * - detail: 子步骤状态摘要
 * - contextSnapshot: { batch, scope, target, threshold, baselinePath, devMode, prodMode }
 */
import { PrismaClient } from "../src/generated/prisma-v3/client.ts"
import { PrismaPg } from "@prisma/adapter-pg"

// 注意：AuditAction 字面量在 packages/event-contracts/src/audit-action.ts 已追加，
// 但 @orrix/agent-os/event-contracts 是 tsup 编译产物，需先 `pnpm --filter @orrix/agent-os/event-contracts build`
// 才能在 apps/web 中通过 dist 导入。本脚本直接用字面量字符串（与 schema 一致）避免构建依赖。
// 若字面量与 schema 漂移，CI 的 event-contracts 单测会捕获。
const PERF_OPTIMIZATION_START = "performance.optimization.start"
const BATCH_TARGET_ID = "batch-1-rerender" // 幂等 key：targetId 唯一

const TS = new Date().toISOString()
const TRACE_ID = `perf-trace-batch-1-${TS}`
const WORKFLOW_RUN_ID = `perf-batch-1-rerender-${TS}`

;(async () => {
  const adapter = new PrismaPg({
    connectionString:
      process.env.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/hermesclaw",
  })
  const prisma = new PrismaClient({ adapter })
  try {
    // ── 幂等保护（D3，选项 A''' 批准）：先查 targetId + action 是否已存在 ──
    // 若已存在 pending 或 success 状态，直接返回现有 auditId，不重复写入。
    const existing = await prisma.auditLog.findFirst({
      where: {
        action: PERF_OPTIMIZATION_START,
        targetId: BATCH_TARGET_ID,
        status: { in: ["pending", "success"] },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, traceId: true, workflowRunId: true, createdAt: true },
    })
    if (existing) {
      console.log(`F2_IDEMPOTENT_SKIP auditId=${existing.id}`)
      console.log(`  existing.status=${existing.status}`)
      console.log(`  existing.traceId=${existing.traceId}`)
      console.log(`  existing.workflowRunId=${existing.workflowRunId}`)
      console.log(`  existing.createdAt=${existing.createdAt?.toISOString?.() ?? existing.createdAt}`)
      // 同步 trace 文件
      const fs = await import("node:fs")
      const path = await import("node:path")
      const traceFile = path.join(
        process.cwd(),
        "docs",
        "performance",
        "perf-audit-trace.json",
      )
      let prev = {}
      if (fs.existsSync(traceFile)) {
        try { prev = JSON.parse(fs.readFileSync(traceFile, "utf-8")) } catch {}
      }
      const prevBatches = (prev && typeof prev === "object" && prev.batches) || {}
      const next = {
        ...prev,
        batches: {
          ...prevBatches,
          [BATCH_TARGET_ID]: {
            auditId: existing.id,
            workflowRunId: existing.workflowRunId,
            traceId: existing.traceId,
            startedAt: existing.createdAt?.toISOString?.() ?? existing.createdAt,
            idempotentReused: true,
            steps: {
              substep1: "completed",
              substep2: "pending",
              substep3: "pending",
              substep4: "pending",
            },
          },
        },
        updatedAt: new Date().toISOString(),
      }
      fs.mkdirSync(path.dirname(traceFile), { recursive: true })
      fs.writeFileSync(traceFile, JSON.stringify(next, null, 2), "utf-8")
      console.log(`  trace_file=${traceFile}`)
      await prisma.$disconnect()
      return
    }

    // 防御：workspaceId 必须存在（dev 一定有 default）
    const ws = await prisma.workspace.findUnique({
      where: { id: "default" },
      select: { id: true },
    })
    if (!ws) {
      console.error("F2_FAIL: workspace 'default' 不存在")
      process.exit(1)
    }

    const detail = `[v3.45 批次 1 子步骤 1 完成] 已建立 perf 基础设施：
- @playwright/test 1.61.1 (devDep)
- apps/web/playwright.config.ts (chromium only, 1 worker)
- PerfEvent v1.1.0: +page / +route / +runId / +iteration
- 单测 +8, 全量 488 tests / 486 pass / 2 fail (与 main 同, 0 回归)
待续：子步骤 2 (生产 baseline) + 子步骤 3 (memtest)。`

    const contextSnapshot = {
      batch: "batch-1-rerender",
      scope: "frontend",
      target: "industry-intel.page.inp+click",
      threshold: "INP p95 -30%",
      baselineDevPath: "docs/performance/baseline-2026-07-13T12-41-38-209Z.json",
      baselineProdPath: null,
      playwrightInstalled: true,
      playwrightVersion: "1.61.1",
      perfEventFields: ["page", "route", "runId", "iteration"],
    }

    const dataPayload = {
      actor: "system",
      action: PERF_OPTIMIZATION_START,
      targetType: "perf_batch",
      targetId: "batch-1-rerender",
      detail,
      riskLevel: "low",
      workspace: { connect: { id: "default" } },
      contextSnapshot,
      automationLevel: "L2",
      triggeredBy: "system",
      status: "pending",
      workflowRunId: WORKFLOW_RUN_ID,
      traceId: TRACE_ID,
    }

    const record = await prisma.auditLog.create({
      data: dataPayload,
    })

    console.log(`F2_OK auditId=${record.id}`)
    console.log(`  action=${record.action}`)
    console.log(`  workspaceId=${record.workspaceId}`)
    console.log(`  workflowRunId=${record.workflowRunId}`)
    console.log(`  traceId=${record.traceId}`)
    console.log(`  audit_trace_id=${record.id}`)

    // 写入审计轨迹文件，便于批次 0/1 报告回填
    const fs = await import("node:fs")
    const path = await import("node:path")
    const traceFile = path.join(
      process.cwd(),
      "docs",
      "performance",
      "perf-audit-trace.json",
    )
    let prev = {}
    if (fs.existsSync(traceFile)) {
      try {
        prev = JSON.parse(fs.readFileSync(traceFile, "utf-8"))
      } catch {}
    }
    const prevBatches = (prev && typeof prev === "object" && prev.batches) || {}
    const next = {
      ...prev,
      batches: {
        ...prevBatches,
        "batch-1-rerender": {
          auditId: record.id,
          workflowRunId: WORKFLOW_RUN_ID,
          traceId: TRACE_ID,
          startedAt: TS,
          steps: {
            substep1: "completed",
            substep2: "pending",
            substep3: "pending",
            substep4: "pending",
          },
        },
      },
      updatedAt: new Date().toISOString(),
    }
    fs.mkdirSync(path.dirname(traceFile), { recursive: true })
    fs.writeFileSync(traceFile, JSON.stringify(next, null, 2), "utf-8")
    console.log(`  trace_file=${traceFile}`)
  } catch (e) {
    console.error("F2_FAIL:", e instanceof Error ? e.message : String(e))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
})()