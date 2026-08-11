/**
 * GET /api/cron/intel-heartbeat
 *
 * 行业情报 Agent 心跳调度入口（Vercel cron 触发）。
 *
 * 流程：
 * 1. Bearer token 鉴权（CRON_SECRET）
 * 2. HeartbeatScheduler.dispatch() → 选定应触发 Agent
 * 3. AgentRunner.run() 对每个 Agent 执行 DAG
 * 4. A2（3s 间隔）在窗口内循环 10 次 tick
 * 5. 返回 { success, dispatched, results }
 *
 * Vercel cron schedule: * * * * * (每 1 分钟)
 * A2 在 handler 内以 3s 间隔循环 20 次
 */
import { NextResponse } from "next/server"
import { logger } from "@/lib/logger"
import { dispatchHeartbeat } from "@/lib/server/agent-runtime/heartbeat-scheduler"
import { runAgent } from "@/lib/server/agent-runtime/agent-runner"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { prisma } from "@/lib/prisma"

const PACK_ID = "industry-intelligence-v2"
const WORKSPACE_ID = "default"

// A2 特殊处理：在 cron 窗口内以 3s 间隔循环
const A2_TICK_INTERVAL_MS = 3_000
const A2_TICK_COUNT = 20 // 60s 窗口 / 3s = 20 ticks

// P0 修复：cron 并发锁，防止上一轮未结束时下一轮重叠执行
let cronRunning = false

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function GET(request: Request): Promise<Response> {
  // C-1 修复：使用集中鉴权（生产环境强制要求 CRON_SECRET）
  const authError = verifyCronSecret(request)
  if (authError) return authError

  // P1 修复：尊重 DISABLE_INTEL_AGENTS 开关
  if (process.env.DISABLE_INTEL_AGENTS === "true") {
    logger.info("[intel-heartbeat] DISABLE_INTEL_AGENTS=true，跳过本次调度")
    return NextResponse.json({
      success: true,
      skipped: true,
      reason: "DISABLE_INTEL_AGENTS=true",
    })
  }

  // P0 修复：并发锁防止 cron 重叠执行
  if (cronRunning) {
    logger.warn("[intel-heartbeat] 上一轮 cron 尚未完成，跳过本次")
    return NextResponse.json({
      success: true,
      skipped: true,
      reason: "previous cron still running",
    })
  }

  const startTime = Date.now()
  cronRunning = true

  try {
    // 1. 调度：选定应触发 Agent
    const { dispatched, skipped } = await dispatchHeartbeat(PACK_ID)

    // P0 修复：对每个 Agent 做 DB 级 elapsed 过滤，防止 cron 每分钟全量执行
    const filteredDispatched: typeof dispatched = []
    for (const item of dispatched) {
      const lastRun = await prisma.workflowRun.findFirst({
        where: {
          agentId: item.agentId,
          status: { in: ["completed", "failed"] },
        },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true },
      })
      if (lastRun?.startedAt) {
        const elapsed = Date.now() - lastRun.startedAt.getTime()
        const intervalMs = item.heartbeatIntervalSec * 1000
        if (elapsed < intervalMs) {
          skipped.push({
            agentId: item.agentId,
            reason: `间隔未到 (${Math.round(elapsed / 1000)}s / ${item.heartbeatIntervalSec}s)`,
          })
          continue
        }
      }
      filteredDispatched.push(item)
    }
    logger.info("[intel-heartbeat] 过滤后待执行", {
      before: dispatched.length,
      after: filteredDispatched.length,
    })

    // 2. 分离 A2（高频）和其他 Agent
    const a2Item = filteredDispatched.find((d) => d.agentId === "A2")
    const otherAgents = filteredDispatched.filter((d) => d.agentId !== "A2")

    // 3. 执行非 A2 Agent（并行，互不依赖）
    const results: Array<{
      agentId: string
      runId: string
      status: string
      durationMs: number
      nodeCount: number
    }> = []

    await Promise.all(
      otherAgents.map(async (item) => {
        try {
          const result = await runAgent({
            agentId: item.agentId,
            packId: PACK_ID,
            workspaceId: WORKSPACE_ID,
          })
          results.push({
            agentId: result.agentId,
            runId: result.runId,
            status: result.status,
            durationMs: result.durationMs,
            nodeCount: result.nodeCount,
          })
        } catch (err) {
          logger.error("[intel-heartbeat] Agent 执行失败", {
            agentId: item.agentId,
            error: err instanceof Error ? err.message : String(err),
          })
          results.push({
            agentId: item.agentId,
            runId: `err-${item.agentId}-${Date.now()}`,
            status: "failed",
            durationMs: 0,
            nodeCount: 0,
          })
        }
      }),
    )

    // 4. A2 高频 tick（串行循环，3s 间隔）
    if (a2Item) {
      try {
        for (let i = 0; i < A2_TICK_COUNT; i++) {
          const tickStart = Date.now()
          try {
            const result = await runAgent({
              agentId: a2Item.agentId,
              packId: PACK_ID,
              workspaceId: WORKSPACE_ID,
            })
            results.push({
              agentId: `${result.agentId}#${i + 1}`,
              runId: result.runId,
              status: result.status,
              durationMs: result.durationMs,
              nodeCount: result.nodeCount,
            })
          } catch (err) {
            logger.error("[intel-heartbeat] A2 tick 失败", {
              tick: i + 1,
              error: err instanceof Error ? err.message : String(err),
            })
          }

          // 保持 3s 间隔（扣除执行耗时）
          const elapsed = Date.now() - tickStart
          const waitMs = Math.max(0, A2_TICK_INTERVAL_MS - elapsed)
          if (waitMs > 0) {
            await sleep(waitMs)
          }
        }
      } catch (err) {
        logger.error("[intel-heartbeat] A2 循环异常", {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    const totalDurationMs = Date.now() - startTime

    logger.info("[intel-heartbeat] Cron 执行完成", {
      dispatchedCount: dispatched.length,
      resultsCount: results.length,
      skippedCount: skipped.length,
      totalDurationMs,
    })

    // AGENTS.md §3.5 维护清理约定：Cron 执行结果写入 maintenance.<task>.completed 审计
    // P2 修复：审计 workspaceId 与 Agent 执行 workspaceId 统一为 WORKSPACE_ID（"default"）
    // 之前用 'system' 导致跨租户场景下审计与执行断链
    const { writeAuditLog } = await import("@/lib/server/audit")
    void writeAuditLog({ actor: 'system', action: 'maintenance.intel-heartbeat.completed', targetType: 'cron', targetId: 'intel-heartbeat', detail: `Intel heartbeat done. Dispatched: ${filteredDispatched.length}, Results: ${results.length}, Duration: ${totalDurationMs}ms`, riskLevel: 'low', workspaceId: WORKSPACE_ID })

    return NextResponse.json({
      success: true,
      data: {
        dispatched: filteredDispatched.map((d) => d.agentId),
        skipped: skipped.map((s) => ({ agentId: s.agentId, reason: s.reason })),
        results,
        totalDurationMs,
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error("[intel-heartbeat] Cron 执行失败", { error: message })
    const { writeAuditLog: wFail } = await import("@/lib/server/audit")
    void wFail({ actor: 'system', action: 'maintenance.intel-heartbeat.failed', targetType: 'cron', targetId: 'intel-heartbeat', detail: `Intel heartbeat failed: ${message}`, riskLevel: 'medium', workspaceId: WORKSPACE_ID })
    return NextResponse.json(
      {
        success: false,
        error: { code: "INTEL_HEARTBEAT_FAILED", message },
      },
      { status: 200 },
    )
  } finally {
    cronRunning = false
  }
}
