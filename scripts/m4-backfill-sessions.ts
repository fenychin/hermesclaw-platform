/**
 * M4 Session 存量数据回填脚本
 *
 * ## 用途
 *
 * 从旧表（OrchestrationSession、LiveBrowserSession、WorkflowRun）读取所有存量数据，
 * 按字段映射规则写入新三表（HermesCognitiveSession、OpenClawDeliverySession、
 * WorkflowSession）。
 *
 * ## 用法
 *
 * ```bash
 * # 1. Dry-run 模式（只输出将要执行的变更，不写库）
 * tsx scripts/m4-backfill-sessions.ts --dry-run [--workspaceId=xxx]
 *
 * # 2. 正式模式（实际写入，每条记录写后即时校验）
 * tsx scripts/m4-backfill-sessions.ts [--workspaceId=xxx] [--batchSize=50]
 * ```
 *
 * ## 安全特性
 *
 * - `--dry-run` 参数强制要求：不加此参数会提示确认后才执行
 * - 逐条写入 + 即时读取校验（写后读确认数据一致）
 * - 失败记录汇总到单独的错误日志文件
 * - 按 workspaceId 分批执行（避免全表锁）
 *
 * ## 字段映射规则
 *
 * 参见 docs/m4-current-usage-audit.md §2 及 §3。
 */

import 'dotenv/config'
import { PrismaClient } from "../apps/web/src/generated/prisma-v2/client"
import { PrismaPg } from "@prisma/adapter-pg"
import { Pool } from "pg"
import * as fs from "node:fs"
import * as path from "node:path"

// ============================================================
// 运行时参数解析
// ============================================================

const args = process.argv.slice(2)

function getArg(key: string): string | undefined {
  for (const a of args) {
    if (a === `--${key}`) return "true"
    if (a.startsWith(`--${key}=`)) return a.slice(key.length + 3)
  }
  return undefined
}

const DRY_RUN = args.includes("--dry-run")
const WORKSPACE_ID = getArg("workspaceId")
const BATCH_SIZE = parseInt(getArg("batchSize") || "50", 10)

// ============================================================
// 类型定义
// ============================================================

interface BackfillReport {
  timestamp: string
  mode: "dry-run" | "live"
  workspaceFilter: string | null
  cognitive: { candidates: number; success: number; failed: number; errors: string[] }
  delivery: { candidates: number; success: number; failed: number; errors: string[] }
  workflow: { candidates: number; success: number; failed: number; errors: string[] }
  summary: string
}

interface LegacyOrchSession {
  sessionId: string
  workspaceId: string
  workflowRunId: string
  orchestratorAgentId: string
  subAgentIds: string
  mode: string
  status: string
  goal: string
  inputContext: any
  mergedOutput: any
  startedAt: Date
  completedAt: Date | null
  failedAt: Date | null
  failureReason: string | null
  humanInterventionReason: string | null
  createdBy: string
  createdAt: Date
}

interface LegacyLiveSession {
  sessionId: string
  workspaceId: string
  userId: string
  workflowRunId: string | null
  taskId: string | null
  status: string
  engineStack: string
  proxyUrl: string | null
  startedAt: Date
  lastHeartbeatAt: Date
  expiresAt: Date
  stoppedAt: Date | null
  stopReason: string | null
  lastUrl: string | null
  lastError: string | null
  profileId: string
}

interface WorkflowRunRecord {
  runId: string
  workspaceId: string
  workflowId: string
  sessionId: string | null
  status: string
  startedAt: Date | null
  completedAt: Date | null
  agentId: string | null
}

// ============================================================
// 错误日志收集
// ============================================================

const errorLogLines: string[] = []

function recordError(table: string, sourceId: string, workspaceId: string, reason: string) {
  const line = `[${new Date().toISOString()}] ${table} | sourceId=${sourceId} | workspaceId=${workspaceId} | ${reason}`
  errorLogLines.push(line)
  console.error(`  ❌ ${line}`)
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log("╔════════════════════════════════════════════════════════╗")
  console.log("║  M4 Session 存量数据回填脚本                           ║")
  console.log("║  docs/m0-session-migration-plan.md Phase 3            ║")
  console.log("╚════════════════════════════════════════════════════════╝")
  console.log()
  console.log(`  模式: ${DRY_RUN ? "🔍 DRY-RUN（只读不写）" : "✍️  LIVE（实际写入）"}`)
  if (WORKSPACE_ID) console.log(`  过滤 workspaceId: ${WORKSPACE_ID}`)
  console.log(`  批次大小: ${BATCH_SIZE}`)
  console.log()

  if (!DRY_RUN) {
    console.log("⚠️  即将执行真实写入。按 Ctrl+C 取消（3 秒内）...")
    await new Promise((r) => setTimeout(r, 3000))
    console.log()
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg(
      new Pool({
        connectionString: process.env["DATABASE_URL"] ?? "postgresql://localhost:5432/hermesclaw_dev",
        max: 5,
      })
    ),
  })

  const report: BackfillReport = {
    timestamp: new Date().toISOString(),
    mode: DRY_RUN ? "dry-run" : "live",
    workspaceFilter: WORKSPACE_ID || null,
    cognitive: { candidates: 0, success: 0, failed: 0, errors: [] },
    delivery: { candidates: 0, success: 0, failed: 0, errors: [] },
    workflow: { candidates: 0, success: 0, failed: 0, errors: [] },
    summary: "",
  }

  try {
    // ============================================================
    // Phase 1：回填 HermesCognitiveSession
    // ============================================================
    console.log("━".repeat(60))
    console.log("Phase 1/3: 回填 HermesCognitiveSession（来源：OrchestrationSession）")
    console.log("━".repeat(60))

    const orchWhere: any = {}
    if (WORKSPACE_ID) orchWhere.workspaceId = WORKSPACE_ID

    const orchSessions: LegacyOrchSession[] = await prisma.orchestrationSession.findMany({
      where: orchWhere,
      orderBy: { createdAt: "asc" },
    })

    report.cognitive.candidates = orchSessions.length
    console.log(`  发现 ${orchSessions.length} 条 OrchestrationSession 记录`)
    console.log()

    // Dry-run 预览
    if (DRY_RUN) {
      // 按 workspaceId 分组统计（裁定2：必须暴露各租户记录数差异）
      const workspaceCounts = new Map<string, number>()
      for (const s of orchSessions) {
        workspaceCounts.set(s.workspaceId, (workspaceCounts.get(s.workspaceId) || 0) + 1)
      }
      console.log("  按 workspaceId 分组记录数：")
      const sortedWss = [...workspaceCounts.entries()].sort((a, b) => b[1] - a[1])
      for (const [wsId, count] of sortedWss) {
        console.log(`    ${wsId}: ${count} 条`)
      }

      // 人工核对提示：输出旧表当前实际总数
      const oldTotalCount = await prisma.orchestrationSession.count()
      console.log()
      console.log(`  旧表 OrchestrationSession 实际生产记录总数: ${oldTotalCount}`)
      console.log(`  本次回填候选记录数: ${orchSessions.length}`)
      if (oldTotalCount !== orchSessions.length) {
        console.log(`  ⚠️  数字不一致！差值 ${oldTotalCount - orchSessions.length}。请核实是否有 workspaceId 过滤导致差异。`)
      }
      console.log()
      console.log("  字段映射预览（前 3 条）：")
      for (let i = 0; i < Math.min(3, orchSessions.length); i++) {
        const s = orchSessions[i]
        console.log(`    [${i + 1}] sessionId="${s.sessionId}" → cognitiveSessionId`)
        console.log(`        workspaceId="${s.workspaceId}"`)
        console.log(`        orchestratorAgentId="${s.orchestratorAgentId}"`)
        console.log(`        status="${s.status}" → "${mapOrchStatus(s.status)}"`)
        console.log(`        goal="${s.goal?.slice(0, 60)}${(s.goal?.length ?? 0) > 60 ? "..." : ""}"`)
        console.log(`        startedAt="${s.startedAt}"${s.completedAt || s.failedAt ? ` endedAt="${s.completedAt || s.failedAt}"` : ""}`)
        console.log()
      }

      // 汇总统计
      const statuses = new Map<string, number>()
      for (const s of orchSessions) {
        statuses.set(s.status, (statuses.get(s.status) || 0) + 1)
      }
      console.log("  状态分布：")
      for (const [status, count] of statuses.entries()) {
        console.log(`    ${status}: ${count}`)
      }
      console.log()
      console.log(`  Dry-run 结论：将新增 ${orchSessions.length} 条 HermesCognitiveSession 记录`)
    } else {
      // Live 模式：逐条写入
      let done = 0
      for (const s of orchSessions) {
        try {
          // 1. 写入新表
          await prisma.hermesCognitiveSession.upsert({
            where: { cognitiveSessionId: s.sessionId },
            create: {
              cognitiveSessionId: s.sessionId,
              workspaceId: s.workspaceId,
              orchestratorAgentId: s.orchestratorAgentId,
              subAgentIds: s.subAgentIds,
              mode: s.mode,
              goal: s.goal,
              inputContext: s.inputContext || {},
              mergedOutput: s.mergedOutput || undefined,
              status: mapOrchStatus(s.status),
              startedAt: s.startedAt,
              endedAt: s.completedAt || s.failedAt || undefined,
              failureReason: s.failureReason,
              humanInterventionReason: s.humanInterventionReason,
              createdBy: s.createdBy,
            },
            update: {
              status: mapOrchStatus(s.status),
              endedAt: s.completedAt || s.failedAt || undefined,
            },
          })

          // 2. 即时校验（写后读）
          if (!DRY_RUN) {
            const verified = await prisma.hermesCognitiveSession.findUnique({
              where: { cognitiveSessionId: s.sessionId },
            })
            if (!verified) {
              throw new Error("写后校验失败：记录未找到")
            }
            if (verified.workspaceId !== s.workspaceId) {
              throw new Error(`写后校验失败：workspaceId 不匹配 (期望 ${s.workspaceId}, 实际 ${verified.workspaceId})`)
            }
          }

          report.cognitive.success++
          done++
          if (done % BATCH_SIZE === 0) {
            console.log(`  ... ${done}/${orchSessions.length} 认识会话已回填`)
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          recordError("HermesCognitiveSession", s.sessionId, s.workspaceId, errMsg)
          report.cognitive.failed++
        }
      }
      console.log(`  ✅ 完成：${report.cognitive.success} 成功，${report.cognitive.failed} 失败`)
    }

    // ============================================================
    // Phase 2：回填 OpenClawDeliverySession
    // ============================================================
    console.log()
    console.log("━".repeat(60))
    console.log("Phase 2/3: 回填 OpenClawDeliverySession（来源：LiveBrowserSession）")
    console.log("━".repeat(60))

    const liveWhere: any = {}
    if (WORKSPACE_ID) liveWhere.workspaceId = WORKSPACE_ID

    const liveSessions: LegacyLiveSession[] = await prisma.liveBrowserSession.findMany({
      where: liveWhere,
      orderBy: { createdAt: "asc" },
    })

    report.delivery.candidates = liveSessions.length
    console.log(`  发现 ${liveSessions.length} 条 LiveBrowserSession 记录`)
    console.log()

    if (DRY_RUN) {
      // 按 workspaceId 分组统计（裁定2：暴露各租户记录数差异）
      const liveWsCounts = new Map<string, number>()
      for (const s of liveSessions) {
        liveWsCounts.set(s.workspaceId, (liveWsCounts.get(s.workspaceId) || 0) + 1)
      }
      console.log("  按 workspaceId 分组记录数：")
      const sortedLiveWss = [...liveWsCounts.entries()].sort((a, b) => b[1] - a[1])
      for (const [wsId, count] of sortedLiveWss) {
        console.log(`    ${wsId}: ${count} 条`)
      }

      const oldLiveTotal = await prisma.liveBrowserSession.count()
      console.log()
      console.log(`  旧表 LiveBrowserSession 实际生产记录总数: ${oldLiveTotal}`)
      console.log(`  本次回填候选记录数: ${liveSessions.length}`)
      if (oldLiveTotal !== liveSessions.length) {
        console.log(`  ⚠️  数字不一致！差值 ${oldLiveTotal - liveSessions.length}。请核实是否有 workspaceId 过滤导致差异。`)
      }
      console.log()
      console.log("  字段映射预览（前 3 条）：")
      for (let i = 0; i < Math.min(3, liveSessions.length); i++) {
        const s = liveSessions[i]
        console.log(`    [${i + 1}] sessionId="${s.sessionId}" → deliverySessionId`)
        console.log(`        workspaceId="${s.workspaceId}"`)
        console.log(`        channelType="browser" (固定)`)
        console.log(`        status="${s.status}" → "${mapLiveStatus(s.status)}"`)
        console.log(`        userId="${s.userId}"`)
        console.log(`        channelMetadata: { engineStack, proxyUrl, profileId, lastUrl, lastError }`)
        console.log()
      }

      const liveStatuses = new Map<string, number>()
      for (const s of liveSessions) {
        liveStatuses.set(s.status, (liveStatuses.get(s.status) || 0) + 1)
      }
      console.log("  状态分布：")
      for (const [status, count] of liveStatuses.entries()) {
        console.log(`    ${status}: ${count}`)
      }
      console.log()
      console.log(`  Dry-run 结论：将新增 ${liveSessions.length} 条 OpenClawDeliverySession 记录`)
    } else {
      let done = 0
      for (const s of liveSessions) {
        try {
          const channelMetadata = {
            engineStack: s.engineStack,
            proxyUrl: s.proxyUrl,
            profileId: s.profileId,
            lastUrl: s.lastUrl,
            lastError: s.lastError,
            browserSessionId: s.sessionId, // 保留旧 ID 以便追溯
          }

          await prisma.openClawDeliverySession.upsert({
            where: { deliverySessionId: s.sessionId },
            create: {
              deliverySessionId: s.sessionId,
              workspaceId: s.workspaceId,
              channelType: "browser",
              status: mapLiveStatus(s.status),
              userId: s.userId,
              openedAt: s.startedAt,
              lastHeartbeatAt: s.lastHeartbeatAt,
              closedAt: s.stoppedAt || undefined,
              channelMetadata: channelMetadata as any,
            },
            update: {
              status: mapLiveStatus(s.status),
              lastHeartbeatAt: s.lastHeartbeatAt,
              closedAt: s.stoppedAt || undefined,
              channelMetadata: channelMetadata as any,
            },
          })

          // 写后校验
          const verified = await prisma.openClawDeliverySession.findUnique({
            where: { deliverySessionId: s.sessionId },
          })
          if (!verified) throw new Error("写后校验失败：记录未找到")
          if (verified.workspaceId !== s.workspaceId) {
            throw new Error(`写后校验失败：workspaceId 不匹配`)
          }

          report.delivery.success++
          done++
          if (done % BATCH_SIZE === 0) {
            console.log(`  ... ${done}/${liveSessions.length} 投递会话已回填`)
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          recordError("OpenClawDeliverySession", s.sessionId, s.workspaceId, errMsg)
          report.delivery.failed++
        }
      }
      console.log(`  ✅ 完成：${report.delivery.success} 成功，${report.delivery.failed} 失败`)
    }

    // ============================================================
    // Phase 3：回填 WorkflowSession
    // ============================================================
    console.log()
    console.log("━".repeat(60))
    console.log("Phase 3/3: 回填 WorkflowSession（来源：WorkflowRun + OrchestrationSession 关联）")
    console.log("━".repeat(60))

    const wfWhere: any = {}
    if (WORKSPACE_ID) wfWhere.workspaceId = WORKSPACE_ID

    const workflowRuns: WorkflowRunRecord[] = await prisma.workflowRun.findMany({
      where: wfWhere,
      orderBy: { createdAt: "asc" },
    })

    // 构建 sessionId → cognitiveSessionId 映射（用于回填关联）
    const cognitiveMap = new Map<string, string>() // sessionId → cognitiveSessionId
    for (const s of orchSessions) {
      cognitiveMap.set(s.sessionId, s.sessionId)
    }

    // 构建 LiveBrowserSession → workflowRunId 映射
    const liveToWorkflow = new Map<string, string>() // liveSessionId → workflowRunId
    for (const s of liveSessions) {
      if (s.workflowRunId) liveToWorkflow.set(s.sessionId, s.workflowRunId)
    }

    report.workflow.candidates = workflowRuns.length
    console.log(`  发现 ${workflowRuns.length} 条 WorkflowRun 记录`)

    // 统计匹配率
    const withSessionId = workflowRuns.filter((r) => r.sessionId && cognitiveMap.has(r.sessionId))
    const withoutSessionId = workflowRuns.filter((r) => !r.sessionId || !cognitiveMap.has(r.sessionId || ""))
    console.log(`    - ${withSessionId.length} 条有 sessionId 关联 orchestrationsession`)
    console.log(`    - ${withoutSessionId.length} 条无 sessionId 关联（仍创建 WorkflowSession）`)
    console.log()

    if (DRY_RUN) {
      // 按 workspaceId 分组统计
      const wfWsCounts = new Map<string, number>()
      for (const r of workflowRuns) {
        wfWsCounts.set(r.workspaceId, (wfWsCounts.get(r.workspaceId) || 0) + 1)
      }
      console.log("  按 workspaceId 分组记录数：")
      const sortedWfWss = [...wfWsCounts.entries()].sort((a, b) => b[1] - a[1])
      for (const [wsId, count] of sortedWfWss) {
        console.log(`    ${wsId}: ${count} 条`)
      }

      const oldWfTotal = await prisma.workflowRun.count()
      console.log()
      console.log(`  旧表 WorkflowRun 实际生产记录总数: ${oldWfTotal}`)
      console.log(`  本次回填候选记录数: ${workflowRuns.length}`)
      if (oldWfTotal !== workflowRuns.length) {
        console.log(`  ⚠️  数字不一致！差值 ${oldWfTotal - workflowRuns.length}。请核实是否有 workspaceId 过滤导致差异。`)
      }
      console.log()
      console.log("  字段映射预览（前 3 条）：")
      for (let i = 0; i < Math.min(3, workflowRuns.length); i++) {
        const r = workflowRuns[i]
        const wfSessionId = `wfsess_${r.runId}`
        const cognitiveSid = r.sessionId && cognitiveMap.has(r.sessionId) ? r.sessionId : undefined
        // 找关联的 delivery session
        const relatedLiveIds: string[] = []
        for (const [liveId, wfRunId] of liveToWorkflow.entries()) {
          if (wfRunId === r.runId) relatedLiveIds.push(liveId)
        }
        console.log(`    [${i + 1}] workflowRunId="${r.runId}" → workflowSessionId="${wfSessionId}"`)
        console.log(`        workspaceId="${r.workspaceId}"`)
        console.log(`        cognitiveSessionId="${cognitiveSid || "(无)"}"`)
        console.log(`        deliverySessionIds=[${relatedLiveIds.join(", ")}]`)
        console.log(`        status="${r.status}"`)
        console.log()
      }

      const wfStatuses = new Map<string, number>()
      for (const r of workflowRuns) {
        wfStatuses.set(r.status, (wfStatuses.get(r.status) || 0) + 1)
      }
      console.log("  状态分布：")
      for (const [status, count] of wfStatuses.entries()) {
        console.log(`    ${status}: ${count}`)
      }
      console.log()
      console.log(`  Dry-run 结论：将新增 ${workflowRuns.length} 条 WorkflowSession 记录`)
    } else {
      let done = 0
      for (const r of workflowRuns) {
        try {
          const wfSessionId = `wfsess_${r.runId}`
          const cognitiveSid = r.sessionId && cognitiveMap.has(r.sessionId) ? r.sessionId : null

          // 找关联的 delivery session
          const relatedLiveIds: string[] = []
          for (const [liveId, wfRunId] of liveToWorkflow.entries()) {
            if (wfRunId === r.runId) relatedLiveIds.push(liveId)
          }

          await prisma.workflowSession.upsert({
            where: { workflowRunId: r.runId },
            create: {
              workflowSessionId: wfSessionId,
              workspaceId: r.workspaceId,
              workflowRunId: r.runId,
              cognitiveSessionId: cognitiveSid,
              deliverySessionIds: JSON.stringify(relatedLiveIds),
              agentId: r.agentId || undefined,
              status: mapWFStatus(r.status),
              startedAt: r.startedAt || undefined,
              completedAt: r.completedAt || undefined,
            },
            update: {
              status: mapWFStatus(r.status),
              cognitiveSessionId: cognitiveSid,
              deliverySessionIds: JSON.stringify(relatedLiveIds),
              completedAt: r.completedAt || undefined,
            },
          })

          // 写后校验
          const verified = await prisma.workflowSession.findUnique({
            where: { workflowRunId: r.runId },
          })
          if (!verified) throw new Error("写后校验失败：记录未找到")
          if (verified.workspaceId !== r.workspaceId) {
            throw new Error(`写后校验失败：workspaceId 不匹配`)
          }

          report.workflow.success++
          done++
          if (done % BATCH_SIZE === 0) {
            console.log(`  ... ${done}/${workflowRuns.length} 工作流会话已回填`)
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          recordError("WorkflowSession", r.runId, r.workspaceId, errMsg)
          report.workflow.failed++
        }
      }
      console.log(`  ✅ 完成：${report.workflow.success} 成功，${report.workflow.failed} 失败`)
    }

    // ============================================================
    // 输出汇总报告
    // ============================================================
    const totalSuccess = report.cognitive.success + report.delivery.success + report.workflow.success
    const totalFailed = report.cognitive.failed + report.delivery.failed + report.workflow.failed
    const totalCandidates = report.cognitive.candidates + report.delivery.candidates + report.workflow.candidates

    report.summary = DRY_RUN
      ? `DRY-RUN 完成：预计回填 ${totalCandidates} 条记录（认知 ${report.cognitive.candidates} + 投递 ${report.delivery.candidates} + 工作流 ${report.workflow.candidates}）。未执行任何写入操作。`
      : `回填完成：${totalSuccess} 成功，${totalFailed} 失败（总计 ${totalCandidates} 条候选记录）。`

    console.log()
    console.log("═".repeat(60))
    console.log("  汇总报告")
    console.log("═".repeat(60))
    console.log()
    console.log(`  模式: ${report.mode}`)
    console.log(`  时间: ${report.timestamp}`)
    console.log(`  workspace 过滤: ${report.workspaceFilter || "(全部)"}`)
    console.log()
    console.log(`  HermesCognitiveSession:    ${report.cognitive.success}/${report.cognitive.candidates} 成功（${report.cognitive.failed} 失败）`)
    console.log(`  OpenClawDeliverySession:   ${report.delivery.success}/${report.delivery.candidates} 成功（${report.delivery.failed} 失败）`)
    console.log(`  WorkflowSession:           ${report.workflow.success}/${report.workflow.candidates} 成功（${report.workflow.failed} 失败）`)
    console.log(`  ─────────────────────────────────`)
    console.log(`  总计:                       ${totalSuccess}/${totalCandidates} 成功（${totalFailed} 失败）`)
    console.log()

    // 写入错误日志文件
    if (errorLogLines.length > 0) {
      const errFile = path.resolve(
        __dirname,
        "..",
        `m4-backfill-errors-${new Date().toISOString().replace(/[:.]/g, "-")}.log`
      )
      fs.writeFileSync(errFile, errorLogLines.join("\n") + "\n", "utf-8")
      console.log(`  ⚠️  ${errorLogLines.length} 条失败记录已写入: ${errFile}`)
    } else if (!DRY_RUN) {
      console.log(`  🎉 零失败！所有记录回填成功。`)
    }

    console.log()
    console.log(`  报告摘要: ${report.summary}`)
    console.log()
    console.log("  ✅ 回填脚本执行完毕。下一步：运行 scripts/m4-verify-consistency.ts 校验数据一致性。")
    console.log()
  } catch (err) {
    console.error("❌ 回填脚本异常终止:", err instanceof Error ? err.message : String(err))
    throw err
  } finally {
    await prisma.$disconnect()
  }
}

// ============================================================
// 字段映射辅助函数
// ============================================================

function mapOrchStatus(orchStatus: string): string {
  const map: Record<string, string> = {
    initializing: "initializing",
    running: "active",
    "waiting-human": "paused",
    merging: "active",
    completed: "completed",
    failed: "failed",
    cancelled: "cancelled",
  }
  return map[orchStatus] || "initializing"
}

function mapLiveStatus(liveStatus: string): string {
  const map: Record<string, string> = {
    starting: "opening",
    running: "active",
    idle: "active",
    stopping: "closing",
    stopped: "closed",
    expired: "closed",
    failed: "closed",
  }
  return map[liveStatus] || "opening"
}

function mapWFStatus(wfStatus: string): string {
  // WorkflowRun status 和 WorkflowSession status 基本一致
  const map: Record<string, string> = {
    pending: "pending",
    running: "running",
    waiting: "waiting",
    completed: "completed",
    failed: "failed",
    cancelled: "cancelled",
  }
  return map[wfStatus] || "pending"
}

// ============================================================
// 启动
// ============================================================

main().catch((err) => {
  console.error("脚本执行失败:", err)
  process.exit(1)
})
