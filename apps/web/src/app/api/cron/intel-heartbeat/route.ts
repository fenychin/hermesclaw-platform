/**
 * GET /api/cron/intel-heartbeat
 *
 * 行业情报 Agent 心跳调度入口（Vercel cron 触发）。
 *
 * 流程：
 * 1. Bearer token 鉴权（CRON_SECRET）
 * 2. HeartbeatScheduler.dispatch() → 选定应触发 Agent
 * 3. 按 (Agent, workspace) 组合做 DB 级 elapsed 过滤
 * 4. AgentRunner.run() 对每个组合执行 DAG（workspaceId 按真实租户写入）
 * 5. A2（3s 间隔）在窗口内循环 tick，每个 tick 覆盖全部工作区
 * 6. 返回 { success, dispatched, results }
 *
 * Vercel cron schedule: * * * * * (每 1 分钟)
 */
import { NextResponse } from "next/server"
import { logger } from "@/lib/logger"
import { dispatchHeartbeat } from "@/lib/server/agent-runtime/heartbeat-scheduler"
import { runAgent } from "@/lib/server/agent-runtime/agent-runner"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { prisma } from "@/lib/prisma"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

const PACK_ID = "industry-intelligence-v2"

// A2 高频 tick：真实节奏由 agent 的 heartbeatIntervalSec 决定（现行 30s）
// 安全上界防止配置异常导致失控；窗口预算确保不占用下一轮 cron
const A2_TICK_MAX = 20
const A2_WINDOW_MS = 55_000 // 60s cron 窗口 - 5s 余量

// P0 修复：cron 并发锁，防止上一轮未结束时下一轮重叠执行
let cronRunning = false

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 多租户遍历：枚举所有存在成员的工作区（对齐 heartbeat-scheduler 的遍历模式） */
async function listWorkspaceIds(): Promise<string[]> {
  const members = await prisma.workspaceMember.findMany({
    distinct: ["workspaceId"],
    select: { workspaceId: true },
    orderBy: { workspaceId: "asc" },
  })
  return members.map((m) => m.workspaceId)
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
    // 1. 调度：选定应触发 Agent，并与每个工作区组合成 (Agent, workspace) 执行单元
    const { dispatched, skipped } = await dispatchHeartbeat(PACK_ID)
    const workspaceIds = await listWorkspaceIds()

    // P0 修复：对每个 (Agent, workspace) 组合做 DB 级 elapsed 过滤，防止 cron 每分钟全量执行
    const filteredDispatched: Array<{
      item: (typeof dispatched)[number]
      workspaceId: string
    }> = []
    for (const workspaceId of workspaceIds) {
      for (const item of dispatched) {
        const lastRun = await prisma.workflowRun.findFirst({
          where: {
            agentId: item.agentId,
            workspaceId,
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
              reason: `[ws=${workspaceId}] 间隔未到 (${Math.round(elapsed / 1000)}s / ${item.heartbeatIntervalSec}s)`,
            })
            continue
          }
        }
        filteredDispatched.push({ item, workspaceId })
      }
    }
    logger.info("[intel-heartbeat] 过滤后待执行", {
      before: dispatched.length * Math.max(workspaceIds.length, 1),
      after: filteredDispatched.length,
    })

    // 2. 分离 A2（高频）和其他 Agent
    const a2Runs = filteredDispatched.filter((d) => d.item.agentId === "A2")
    const otherRuns = filteredDispatched.filter((d) => d.item.agentId !== "A2")

    // 3. 执行非 A2 Agent（并行，互不依赖）
    const results: Array<{
      agentId: string
      runId: string
      status: string
      durationMs: number
      nodeCount: number
    }> = []

    await Promise.all(
      otherRuns.map(async ({ item, workspaceId }) => {
        try {
          const result = await runAgent({
            agentId: item.agentId,
            packId: PACK_ID,
            workspaceId,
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
            workspaceId,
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

    // 4. A2 高频 tick（间隔感知：按 heartbeatIntervalSec 调度，绝不背靠背打满）
    //    原实现固定 3s×20 次，无视 30s 心跳间隔，导致每分钟每工作区 20 次 runAgent
    //    （每次 runAgent 数十次 DB 写 → 持续写放大）。现改为：
    //    a) 每拍前按 (agent, workspace) 复查 elapsed，到期才执行；
    //    b) 间隔不足则推进到下一拍（sleep min(interval, 窗口余量)）；
    //    c) 超出 55s 窗口预算即退出。
    if (a2Runs.length > 0) {
      try {
        for (let i = 0; i < A2_TICK_MAX; i++) {
          const tickStart = Date.now()
          if (tickStart - startTime > A2_WINDOW_MS) break

          // 逐 (agent, workspace) 复查 lastRun：仅执行「距上次完成/失败 ≥ heartbeatIntervalSec」的单元
          const due: Array<{ item: (typeof dispatched)[number]; workspaceId: string }> = []
          for (const pair of a2Runs) {
            const intervalMs = Math.max(pair.item.heartbeatIntervalSec, 1) * 1000
            const lastRun = await prisma.workflowRun.findFirst({
              where: {
                agentId: pair.item.agentId,
                workspaceId: pair.workspaceId,
                status: { in: ["completed", "failed"] },
              },
              orderBy: { startedAt: "desc" },
              select: { startedAt: true },
            })
            if (!lastRun?.startedAt || tickStart - lastRun.startedAt.getTime() >= intervalMs) {
              due.push(pair)
            }
          }
          if (due.length === 0) break

          for (const { item, workspaceId } of due) {
            try {
              const result = await runAgent({
                agentId: item.agentId,
                packId: PACK_ID,
                workspaceId,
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
                workspaceId,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }

          // 推进到下一拍：按本轮最小到期间隔 sleep（不超过窗口余量）
          const minIntervalMs = Math.min(
            ...due.map((p) => Math.max(p.item.heartbeatIntervalSec, 1) * 1000)
          )
          const windowLeft = A2_WINDOW_MS - (Date.now() - startTime)
          const waitMs = Math.min(minIntervalMs, Math.max(0, windowLeft))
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
    // 平台级维护审计统一落在系统工作区（ws-system）；Agent 执行审计由 runner 按真实租户写入
    const { writeAuditLog } = await import("@/lib/server/audit")
    void writeAuditLog({ actor: 'system', action: 'maintenance.intel-heartbeat.completed', targetType: 'cron', targetId: 'intel-heartbeat', detail: `Intel heartbeat done. Dispatched: ${filteredDispatched.length}, Results: ${results.length}, Duration: ${totalDurationMs}ms`, riskLevel: 'low', workspaceId: SYSTEM_WORKSPACE_ID })

    return NextResponse.json({
      success: true,
      data: {
        dispatched: filteredDispatched.map((d) => d.item.agentId),
        skipped: skipped.map((s) => ({ agentId: s.agentId, reason: s.reason })),
        results,
        totalDurationMs,
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error("[intel-heartbeat] Cron 执行失败", { error: message })
    const { writeAuditLog: wFail } = await import("@/lib/server/audit")
    void wFail({ actor: 'system', action: 'maintenance.intel-heartbeat.failed', targetType: 'cron', targetId: 'intel-heartbeat', detail: `Intel heartbeat failed: ${message}`, riskLevel: 'medium', workspaceId: SYSTEM_WORKSPACE_ID })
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
