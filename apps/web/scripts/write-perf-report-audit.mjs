/**
 * F2 收尾：写 1 条 PERF_REPORT_WRITE 审计到 dev DB（用户已批 F2）
 *
 * 闭环：
 * 1. 写 1 条 audit 记录 perf-report-batch-1-<ts>.md 产出
 * 2. 同步 perf-audit-trace.json 标记批次 1 收尾
 *
 * 字段映射（createAuditEntry 等价）：
 * - actor: "system"
 * - action: AuditAction.PERF_REPORT_WRITE ("performance.report.write")
 * - targetType: "perf_report"
 * - targetId: "perf-report-batch-1-2026-07-13"
 * - workspaceId: "default"
 * - riskLevel: "low"
 * - automationLevel: "L2"
 * - triggeredBy: "system"
 * - workflowRunId: 沿用主审计
 * - traceId: 沿用主审计
 * - detail: 批次 1 收尾摘要
 * - contextSnapshot: 4 子步骤状态 + 业务改动清单 + 关键缺口
 */
import { PrismaClient } from "../src/generated/prisma-v3/client.ts"
import { PrismaPg } from "@prisma/adapter-pg"
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const PERF_REPORT_WRITE = "performance.report.write"
const REPORT_TARGET_ID = "perf-report-batch-1-2026-07-13"

// 沿用主审计的 workflowRunId + traceId（保证审计链完整）
const WORKFLOW_RUN_ID = "perf-batch-1-rerender-2026-07-13T13:34:30.245Z"
const TRACE_ID = "perf-trace-batch-1-2026-07-13T13:34:30.245Z"
const TS = new Date().toISOString()

;(async () => {
  const adapter = new PrismaPg({
    connectionString:
      process.env.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/hermesclaw",
  })
  const prisma = new PrismaClient({ adapter })
  try {
    // 0. 幂等保护：先查是否已写过同 targetId 的 PERF_REPORT_WRITE
    const existing = await prisma.auditLog.findFirst({
      where: {
        action: PERF_REPORT_WRITE,
        targetId: REPORT_TARGET_ID,
        status: { in: ["pending", "success"] },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, createdAt: true },
    })
    if (existing) {
      console.log(`F2_IDEMPOTENT_SKIP auditId=${existing.id} (already wrote for this report)`)
      await prisma.$disconnect()
      return
    }

    // 1. 防御：workspace 存在性
    const ws = await prisma.workspace.findUnique({
      where: { id: "default" },
      select: { id: true },
    })
    if (!ws) {
      console.error("F2_REPORT_FAIL: workspace 'default' 不存在")
      process.exit(1)
    }

    const detail = `[v3.45 批次 1 收尾报告] 用户选项 F2 批准。
已完成：
- 批次 0 baseline (dev)
- 批次 1 子步骤 1: 基础设施 (@playwright/test 1.61.1 + PerfEvent v1.1.0 + 23 单测)
- 批次 1 子步骤 2: dev fallback baseline (识别 2 个 P1 瓶颈 P1-B3 + P1-B4)
- 批次 1 子步骤 3: memtest 单页验证 (dashboard × 5 循环, listeners 609.6→0)
- 批次 1 子步骤 4: F4 R3 极简版 (startTransition 包裹 setCheckpoints)
- 顺手修复: K-6 (base-ui asChild) + K-9 (chat Actor) + K-10+K-11 (heartbeat imports)
- F2 治理: 1 主审计 (cmrj9knq900001cv0jjsy5onz) + 1 cleanup 审计 (cmrj9ow8dy0000rgv0ynnpw2sw)
未完成（移交后续批次）：
- apps/web 全量 vitest 验证 (auto mode 拒跑 74 failed 排查)
- 生产模式 baseline (K-12 eventcontracts-shim 阻塞)
- 全量 memtest 5 页 × 20 循环 (用户批 P2 降级为单页)
- DB EXPLAIN (psql 不在 PATH)
- INP/LCP/CLS Web Vitals (批次 2 引入)`

    const contextSnapshot = {
      batch: "batch-1-rerender",
      finalStatus: "completed (R3 simplified, R1 complex rolled back)",
      substeps: {
        substep1: "completed (infra: playwright + PerfEvent + tests)",
        substep2: "completed (dev fallback baseline, K-12 blocked prod)",
        substep3: "completed (single-page memtest, P2 downgraded from 5-page × 20)",
        substep4: "completed (R3 startTransition in approvals-client.tsx)",
      },
      fixesApplied: [
        "K-6 confirm-required-dialog.tsx (base-ui asChild removal)",
        "K-9 chat-cognitive-service.ts (Actor import removal)",
        "K-10+K-11 mock-heartbeat-emitter.ts (process-metrics imports)",
        "R3 approvals-client.tsx (startTransition wrap setCheckpoints)",
      ],
      r1RolledBack: [
        "checkpoint-countdown-emitter.ts (deleted)",
        "checkpoint-countdown.tsx (deleted)",
        "approvals-client.tsx CheckpointCountdown import (reverted)",
      ],
      openDebt: [
        "K-12 @hermesclaw/eventcontracts-shim missing (blocks prod build)",
        "K-13+ likely similar import drift in main (deferred)",
        "K-8 port 3000 occupied by PID 23500 (deferred cleanup)",
      ],
      performanceFindings: [
        "P1-B3: /api/audit p95 long-tail 191ms → 572ms (+200%) — new finding",
        "P1-B4: SSE TTFB 277ms — new measurement (was missing in batch 0)",
        "P1-B1 (batch 0): /api/audit cold compile 190ms — moved to batch 3",
      ],
      mainAuditId: "cmrj9knq900001cv0jjsy5onz",
      cleanupAuditId: "cmrj9ow8dy0000rgv0ynnpw2sw",
      reportPath: "docs/performance/perf-report-batch-1-2026-07-13.md",
      traceFilePath: "apps/web/docs/performance/perf-audit-trace.json",
    }

    const record = await prisma.auditLog.create({
      data: {
        actor: "system",
        action: PERF_REPORT_WRITE,
        targetType: "perf_report",
        targetId: REPORT_TARGET_ID,
        detail,
        riskLevel: "low",
        workspace: { connect: { id: "default" } },
        contextSnapshot,
        automationLevel: "L2",
        triggeredBy: "system",
        status: "success", // 收尾报告一次性写入，标记为 success（非预记录）
        workflowRunId: WORKFLOW_RUN_ID,
        traceId: TRACE_ID,
      },
    })

    console.log(`F2_REPORT_OK auditId=${record.id}`)
    console.log(`  action=${record.action}`)
    console.log(`  targetId=${record.targetId}`)
    console.log(`  status=${record.status}`)
    console.log(`  workspaceId=${record.workspaceId}`)
    console.log(`  workflowRunId=${record.workflowRunId}`)
    console.log(`  traceId=${record.traceId}`)
  } catch (e) {
    console.error("F2_REPORT_FAIL:", e instanceof Error ? e.message : String(e))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
})()