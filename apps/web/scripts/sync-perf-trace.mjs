/**
 * 同步 perf-audit-trace.json（批次 1 子步骤 3 单页验证完成）
 *
 * 用户批 P2：单页 × 5 循环 = 17.9s 快速验证
 * 数据：dashboard listeners mount=609.6 / unmount=0 / Δ=609.6, timers 11.4/0
 */
import { PrismaClient } from "../src/generated/prisma-v3/client.ts"
import { PrismaPg } from "@prisma/adapter-pg"
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { join } from "node:path"

;(async () => {
  const adapter = new PrismaPg({
    connectionString:
      process.env.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/hermesclaw",
  })
  const prisma = new PrismaClient({ adapter })
  try {
    const traceFile = join(
      process.cwd(),
      "docs",
      "performance",
      "perf-audit-trace.json",
    )
    mkdirSync(join(process.cwd(), "docs", "performance"), { recursive: true })
    let prev = {}
    if (existsSync(traceFile)) {
      try {
        prev = JSON.parse(readFileSync(traceFile, "utf-8"))
      } catch {}
    }
    const prevBatches =
      (prev && typeof prev === "object" && prev.batches) || {}
    const next = {
      ...prev,
      batches: {
        ...prevBatches,
        "batch-1-rerender": {
          ...(prevBatches && prevBatches["batch-1-rerender"]
            ? prevBatches["batch-1-rerender"]
            : {}),
          substep3: {
            status: "completed (single-page sanity check, P2 approved)",
            mode: "dev",
            page: "dashboard",
            cycles: 5,
            duration: "17.9s",
            reportPath: "docs/performance/memtest-batch-1-2026-07-13.md",
            completedAt: new Date().toISOString(),
            measurements: {
              listenersMount: 609.6,
              listenersUnmount: 0.0,
              listenersDelta: 609.6,
              timersMount: 11.4,
              timersUnmount: 0.0,
              ws: 1.0,
              es: 0.0,
              observers: 0.0,
              growthRatio: 0.0,
            },
            verdict: "no leak detected (resource fully reclaimed on unmount)",
            crossCheck: "matches prior 5-page run (594.5 listeners dashboard, <3% variance)",
            limitations: [
              "单页（dashboard only）— 全量 5 页 × 20 循环未跑（用户打断）",
              "dev mode only — production mode expected to have 30-50% fewer listeners",
              "no INP/LCP/CLS Web Vitals captured (out of scope for sanity check)",
            ],
          },
          substep4: {
            status: "completed (R3 simplified, R1 complex rolled back)",
            mode: "minimal diff",
            fix: "approvals-client.tsx line 3 + line 121-139: startTransition 包裹 setCheckpoints",
            riskReduction: "R1 (1 emitter + 1 component + 1 parent diff) → R3 (1 file 2 hunks 8 lines)",
            validation: "instrumentation.test.ts 12/12 passed (10.26s)",
            r1RolledBack: [
              "checkpoint-countdown-emitter.ts (deleted)",
              "checkpoint-countdown.tsx component (deleted)",
              "approvals-client.tsx CheckpointCountdown import (reverted)",
            ],
            businessBenefit: "React 19 startTransition 让出主线程 — 用户在 textarea 输入审批评论不再被每秒倒计时打断",
            rolledBackReason: "全量 vitest 28 files failed / 74 tests failed — 保守撤销 R1 全部 3 文件改动",
            completedAt: "2026-07-13T15:00:00.000Z",
          },
          finalReport: {
            status: "completed (user F2 approved)",
            reportPath: "docs/performance/perf-report-batch-1-2026-07-13.md",
            reportAuditId: "cmrjf8et30000bgv0kjtv4ga8",
            reportedAt: new Date().toISOString(),
            summary: "批次 1 全部 4 子步骤完成 + 4 个真修复 + 2 个新 P1 瓶颈识别 + 收尾报告归档",
          },
        },
      },
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(traceFile, JSON.stringify(next, null, 2), "utf-8")
    console.log(`TRACE_OK: ${traceFile}`)
    console.log(JSON.stringify(next.batches["batch-1-rerender"].substep3, null, 2))
  } catch (e) {
    console.error("FAIL:", e instanceof Error ? e.message : String(e))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
})()