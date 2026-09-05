/**
 * GET /api/cron/memory-distill
 *
 * M11 Phase 2 B3:激活 MemoryDistillService 的生产调用点 —— 梦境提炼 cron。
 * 对窗口内(滚动 24h)的活跃记忆做启发式提炼(insight/pattern/skill-candidate),
 * skill-candidate 经 SkillForgeService 锻造为 LearnedSkillDraft 进入审批链,
 * pattern/insight 证据中的 short 记忆晋升为 mid(写 MemoryRevision,KCL 可追溯)。
 *
 * 调度:每天 02:30 UTC(北京 10:30),位于 memory-consolidation(02:00)与
 * prune-render-cache(03:30)之间,避免低峰时段任务堆积(参 vercel.json + docker/crontab)
 * 鉴权:Authorization: Bearer $CRON_SECRET(与 /api/cron/memory-consolidation 一致)
 *
 * 流程:
 * 1. 扫描提炼窗口内存在活跃记忆的 workspace(distinct 一次查询)
 * 2. 对每个 workspace 构造 MemoryDistillJob(trigger=cron,tierScope=agent/project/org)
 *    调用 MemoryDistillService.runDistillForWorkspace
 * 3. Forge 联动产物(submitted/rejected-precheck)纳入 summary,由 AuditLog 承载
 * 4. 全程写 AuditLog,单 workspace 失败不阻断其他
 *
 * 治理对齐:
 * - AuditLog 一致记录 traceId(贯穿提炼/锻造/晋升全链路)
 * - 失败隔离:try/catch 包裹单 workspace,继续下一个
 * - 聚合响应限制 ≤ 50 条 workspace 记录,避免响应膨胀
 * - 隐私边界:restricted 记忆由服务在源头排除,user-explicit 不参与自动晋升(设计 §4)
 *
 * UIRR 五层复用判定(CLAUDE.md §16.2 / AGENTS.md §12 强制产出物):
 * - L2 Harness 治理对象:命中( LearnedSkillDraft 审批链 + AuditLog)
 * - L5 既有 adapter:命中(memory-consolidation cron 先例 + MemoryDistillService)
 * 结论:L2/L5 命中即停止 → 本路由只做「调度 + 隔离 + 审计」,零自研提炼逻辑。
 *
 * @module apps/web
 */
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import { MemoryDistillService } from "@/lib/server/memory/memory-distill-service"
import type { MemoryDistillJob } from "@orrix/agent-os/event-contracts"
import crypto from "crypto"

export const dynamic = "force-dynamic"
export const maxDuration = 300 // 与 vercel.json cron 配置一致

const ACTOR = "system:cron-memory-distill"
const DISTILL_WINDOW_MS = 24 * 60 * 60 * 1000 // 滚动 24h 提炼窗口
const MAX_WORKSPACES_IN_RESPONSE = 50 // 项目约束:聚合数据上限

export async function GET(request: Request) {
  // ── 鉴权:集中鉴权(生产环境强制要求 CRON_SECRET) ──────────────
  const authError = verifyCronSecret(request)
  if (authError) return authError

  const traceId = `cron-mem-distill-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const startedAt = Date.now()
  logger.info("[cron-memory-distill] 开始执行", { traceId })

  const windowTo = new Date()
  const windowFrom = new Date(windowTo.getTime() - DISTILL_WINDOW_MS)

  const summary = {
    traceId,
    window: { from: windowFrom.toISOString(), to: windowTo.toISOString() },
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null as string | null,
    durationMs: 0,
    workspacesScanned: 0,
    workspacesInResponse: 0,
    distillAttempts: 0,
    distillSuccesses: 0,
    findingsTotal: 0,
    forgeSubmitted: 0,
    forgeRejected: 0,
    promotedMemories: 0,
    errors: [] as Array<{ workspaceId: string; error: string }>,
    workspaceResults: [] as Array<{
      workspaceId: string
      status: string
      findings: number
      promoted: number
      forgeSubmitted: number
      forgeRejected: number
      degradedCount: number
    }>,
  }

  try {
    // ── 1. 找出提炼窗口内存在活跃记忆的 workspace(distinct 一次查询) ────
    const recentMemories = await prisma.memory.findMany({
      where: {
        status: "active",
        frozen: false,
        createdAt: { gte: windowFrom, lte: windowTo },
      },
      select: { workspaceId: true },
      distinct: ["workspaceId"],
    })
    const workspaceSet = new Set(recentMemories.map((m) => m.workspaceId))
    summary.workspacesScanned = workspaceSet.size

    // ── 2. 按 workspace 逐个提炼(失败隔离) ─────────────────────
    for (const workspaceId of workspaceSet) {
      summary.distillAttempts += 1
      const job: MemoryDistillJob = {
        jobId: `mjd-${crypto.randomUUID()}`,
        workspaceId,
        trigger: "cron",
        window: { from: windowFrom.toISOString(), to: windowTo.toISOString() },
        tierScope: ["agent", "project", "org"],
      }
      try {
        const output = await MemoryDistillService.runDistillForWorkspace(job, {
          actor: ACTOR,
          traceId,
        })
        summary.distillSuccesses += 1
        const forgeSubmitted = output.forgeOutcomes.filter(
          (o) => o.forgeResult.status === "submitted",
        ).length
        const forgeRejected = output.forgeOutcomes.length - forgeSubmitted
        summary.findingsTotal += output.result.findings.length
        summary.forgeSubmitted += forgeSubmitted
        summary.forgeRejected += forgeRejected
        summary.promotedMemories += output.result.promotedMemoryIds.length
        summary.workspaceResults.push({
          workspaceId,
          status: output.result.status,
          findings: output.result.findings.length,
          promoted: output.result.promotedMemoryIds.length,
          forgeSubmitted,
          forgeRejected,
          degradedCount: output.result.degradedTo.length,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        summary.errors.push({ workspaceId, error: msg })
        logger.warn("[cron-memory-distill] 单 workspace 提炼失败,继续下一个", {
          traceId,
          workspaceId,
          error: msg,
        })
      }
    }

    // ── 3. 写 AuditLog(成功/失败均写) ─────────────────────────
    summary.workspaceResults = summary.workspaceResults.slice(0, MAX_WORKSPACES_IN_RESPONSE)
    summary.workspacesInResponse = summary.workspaceResults.length
    summary.durationMs = Date.now() - startedAt
    summary.finishedAt = new Date().toISOString()

    const auditAction =
      summary.errors.length === 0
        ? "maintenance.memory-distill.completed"
        : "maintenance.memory-distill.partial"
    const auditRiskLevel = summary.errors.length === 0 ? "low" : "medium"

    await writeAuditLog({
      actor: ACTOR,
      action: auditAction,
      targetType: "memory",
      targetId: traceId,
      detail: `梦境提炼 cron 完成:扫描 ${summary.workspacesScanned} 个 workspace,` +
        `提炼 ${summary.distillSuccesses}/${summary.distillAttempts} 次,` +
        `发现 ${summary.findingsTotal} 条,锻造草稿 submitted ${summary.forgeSubmitted}/rejected ${summary.forgeRejected},` +
        `晋升记忆 ${summary.promotedMemories} 条,错误 ${summary.errors.length} 个,耗时 ${summary.durationMs}ms`,
      riskLevel: auditRiskLevel,
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: {
        ...summary,
        // traceId 显式置后,避免被 summary 展开覆盖
        traceId,
        // 错误详情限制 ≤ 50 条,避免 AuditLog 膨胀
        errors: summary.errors.slice(0, 50),
      },
    }).catch((err: unknown) => {
      logger.error("[cron-memory-distill] AuditLog 写入失败", {
        traceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    logger.info("[cron-memory-distill] 执行完成", {
      traceId,
      durationMs: summary.durationMs,
      workspacesScanned: summary.workspacesScanned,
      distillSuccesses: summary.distillSuccesses,
      findingsTotal: summary.findingsTotal,
      forgeSubmitted: summary.forgeSubmitted,
      promotedMemories: summary.promotedMemories,
      errorCount: summary.errors.length,
    })

    return NextResponse.json({ success: true, data: summary })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.error("[cron-memory-distill] 整体失败", { traceId, error: msg })

    await writeAuditLog({
      actor: ACTOR,
      action: "maintenance.memory-distill.failed",
      targetType: "memory",
      targetId: traceId,
      detail: `梦境提炼 cron 失败: ${msg}`,
      riskLevel: "high",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: { traceId, error: msg, partialSummary: summary },
    }).catch(() => {})

    // cron 失败返回 200,避免 Vercel/Docker 反复重试(参 memory-consolidation 模式)
    return NextResponse.json(
      { success: false, error: { code: "CRON_MEMORY_DISTILL_FAILED", message: msg, traceId } },
      { status: 200 },
    )
  }
}
