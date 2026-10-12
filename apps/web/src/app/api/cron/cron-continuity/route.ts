/**
 * GET /api/cron/cron-continuity
 *
 * M11 Phase 2 B4:激活 CronContinuityService 的生产调用点 —— Cron 连续性对账 cron。
 * 对 UserSchedule 与 CronContinuitySnapshot 做双向对账:
 * - enabled 排程无开放态快照 → 捕获 scheduled 快照(契约 parse + 隐私 precheck)
 * - paused 快照且排程恢复启用 → 恢复为 scheduled(状态机合法转换)
 * - 开放态快照的 cronExpression/nextRunAt 变化 → 刷新快照元数据(keep-alive)
 * - 排程被停用/删除但快照仍开放(非 paused)→ 快照置 paused
 *
 * 交接(recordHandoff)与接管(takeOver)不走本 cron —— 实例层事件(重启/超时/
 * 迁移/手动)由调用方经服务显式触发,禁止 cron 隐式推断交接(设计 §2.5:
 * 交接必须显式落库留痕,禁止隐式内存态传递)。
 *
 * 调度:每天 02:45 UTC(北京 10:45),位于 memory-distill(02:30)与
 * prune-render-cache(03:30)之间,与既有低峰任务错峰(参 vercel.json + docker/crontab)
 * 鉴权:Authorization: Bearer $CRON_SECRET(与 /api/cron/memory-distill 一致)
 *
 * 流程:
 * 1. 一次查询全部 UserSchedule(含 disabled —— 停用排程的孤儿快照也要对账),按 workspace 分组
 * 2. 对每个 workspace 做四向对账(捕获/恢复/刷新/暂停),失败隔离
 * 3. 对账结果纳入 summary,由 AuditLog 承载
 * 4. 全程写 AuditLog,单 workspace 失败不阻断其他
 *
 * 治理对齐:
 * - AuditLog 一致记录 traceId(贯穿对账全链路)
 * - 失败隔离:try/catch 包裹单 workspace,继续下一个
 * - 聚合响应限制 ≤ 50 条 workspace 记录,避免响应膨胀
 * - 隐私边界:快照 contextPayload 仅承载排程元数据(source 标识),不承载记忆
 *   原文;写入前必经服务层隐私 precheck(设计 §4 规则2/规则5 —— 内容级承载
 *   key 拒绝 + 凭据形态 [REDACTED] 消毒)
 *
 * UIRR 五层复用判定(CLAUDE.md §16.2 / AGENTS.md §12 强制产出物):
 * - L2 Harness 治理对象:命中(CronContinuitySnapshot/CronHandoffRecord 治理承载 + AuditLog)
 * - L5 既有 adapter:命中(memory-distill cron 先例 + CronContinuityService 直接复用)
 * 结论:L2/L5 命中即停止 → 本路由只做「对账 + 隔离 + 审计」,零自研状态机逻辑。
 *
 * @module apps/web
 */
import { NextResponse } from "next/server"
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"
import { verifyCronSecret } from "@/lib/server/cron-auth"
import {
  CronContinuityService,
} from "@/lib/server/memory/cron-continuity-service"

export const dynamic = "force-dynamic"
export const maxDuration = 300 // 与 vercel.json cron 配置一致

const ACTOR = "system:cron-cron-continuity"
const MAX_WORKSPACES_IN_RESPONSE = 50 // 项目约束:聚合数据上限

export async function GET(request: Request) {
  // ── 鉴权:集中鉴权(生产环境强制要求 CRON_SECRET) ──────────────
  const authError = verifyCronSecret(request)
  if (authError) return authError

  const traceId = `cron-cron-continuity-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const startedAt = Date.now()
  logger.info("[cron-cron-continuity] 开始执行", { traceId })

  const ctx = { actor: ACTOR, traceId }

  const summary = {
    traceId,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null as string | null,
    durationMs: 0,
    workspacesScanned: 0,
    schedulesScanned: 0,
    snapshotsCaptured: 0,
    snapshotsRefreshed: 0,
    snapshotsPaused: 0,
    snapshotsResumed: 0,
    errors: [] as Array<{ workspaceId: string; error: string }>,
    workspaceResults: [] as Array<{
      workspaceId: string
      status: string
      captured: number
      refreshed: number
      paused: number
      resumed: number
    }>,
  }

  try {
    // ── 1. 一次查询全部排程(含 disabled),按 workspace 分组 ─────────
    // 含 disabled 的原因:排程停用/删除后,其开放态快照需要被对账暂停
    const schedules = await prisma.userSchedule.findMany({
      select: {
        id: true,
        workspaceId: true,
        enabled: true,
        cronExpression: true,
        nextRunAt: true,
        targetWorkflowTemplateId: true,
      },
    })
    const byWorkspace = new Map<string, typeof schedules>()
    for (const schedule of schedules) {
      const list = byWorkspace.get(schedule.workspaceId) ?? []
      list.push(schedule)
      byWorkspace.set(schedule.workspaceId, list)
    }
    summary.workspacesScanned = byWorkspace.size
    summary.schedulesScanned = schedules.filter((s) => s.enabled).length

    // ── 2. 按 workspace 逐个对账(失败隔离) ─────────────────────
    for (const [workspaceId, wsSchedules] of byWorkspace) {
      const result = { captured: 0, refreshed: 0, paused: 0, resumed: 0 }
      try {
        const openSnapshots = await CronContinuityService.listOpenSnapshots(workspaceId)
        const openByScheduleId = new Map(openSnapshots.map((snap) => [snap.scheduleId, snap]))
        const enabledSchedules = wsSchedules.filter((s) => s.enabled)
        const enabledScheduleIds = new Set(enabledSchedules.map((s) => s.id))

        // 2a. enabled 排程:恢复 paused 快照 / 刷新元数据 / 捕获缺失快照
        for (const schedule of enabledSchedules) {
          const open = openByScheduleId.get(schedule.id)
          if (open) {
            if (open.state === "paused") {
              await CronContinuityService.transitionState(open.snapshotId, "scheduled", ctx)
              result.resumed += 1
            }
            const openNextRunAt = open.nextRunAt ? open.nextRunAt.toISOString() : null
            if (
              open.cronExpression !== schedule.cronExpression ||
              openNextRunAt !== (schedule.nextRunAt ? schedule.nextRunAt.toISOString() : null)
            ) {
              await prisma.cronContinuitySnapshot.update({
                where: { snapshotId: open.snapshotId },
                data: {
                  cronExpression: schedule.cronExpression,
                  nextRunAt: schedule.nextRunAt,
                },
              })
              result.refreshed += 1
            }
          } else {
            await CronContinuityService.captureSnapshot(
              {
                workspaceId,
                scheduleId: schedule.id,
                taskId: schedule.targetWorkflowTemplateId ?? schedule.id,
                state: "scheduled",
                cronExpression: schedule.cronExpression,
                nextRunAt: schedule.nextRunAt ?? undefined,
                contextPayload: { source: "cron-cron-continuity" },
              },
              ctx,
            )
            result.captured += 1
          }
        }

        // 2b. 孤儿快照:排程停用/删除 → 开放态(非 paused)置 paused
        for (const snap of openSnapshots) {
          if (!enabledScheduleIds.has(snap.scheduleId) && snap.state !== "paused") {
            await CronContinuityService.transitionState(snap.snapshotId, "paused", ctx)
            result.paused += 1
          }
        }

        summary.snapshotsCaptured += result.captured
        summary.snapshotsRefreshed += result.refreshed
        summary.snapshotsPaused += result.paused
        summary.snapshotsResumed += result.resumed
        summary.workspaceResults.push({
          workspaceId,
          status: "ok",
          ...result,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        summary.errors.push({ workspaceId, error: msg })
        logger.warn("[cron-cron-continuity] 单 workspace 对账失败,继续下一个", {
          traceId,
          workspaceId,
          error: msg,
        })
      }
    }

    // ── 3. 写 AuditLog(成功/失败均写) ─────────────────────────
    summary.workspaceResults = summary.workspaceResults.slice(0, MAX_WORKSPACES_IN_RESPONSE)
    summary.durationMs = Date.now() - startedAt
    summary.finishedAt = new Date().toISOString()

    const auditAction =
      summary.errors.length === 0
        ? "maintenance.cron-continuity.completed"
        : "maintenance.cron-continuity.partial"
    const auditRiskLevel = summary.errors.length === 0 ? "low" : "medium"

    await writeAuditLog({
      actor: ACTOR,
      action: auditAction,
      targetType: "cron-continuity",
      targetId: traceId,
      detail: `连续性对账 cron 完成:扫描 ${summary.workspacesScanned} 个 workspace / ` +
        `${summary.schedulesScanned} 个启用排程,捕获 ${summary.snapshotsCaptured},` +
        `刷新 ${summary.snapshotsRefreshed},暂停 ${summary.snapshotsPaused},` +
        `恢复 ${summary.snapshotsResumed},错误 ${summary.errors.length} 个,耗时 ${summary.durationMs}ms`,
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
      logger.error("[cron-cron-continuity] AuditLog 写入失败", {
        traceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    logger.info("[cron-cron-continuity] 执行完成", {
      traceId,
      durationMs: summary.durationMs,
      workspacesScanned: summary.workspacesScanned,
      schedulesScanned: summary.schedulesScanned,
      snapshotsCaptured: summary.snapshotsCaptured,
      snapshotsRefreshed: summary.snapshotsRefreshed,
      snapshotsPaused: summary.snapshotsPaused,
      snapshotsResumed: summary.snapshotsResumed,
      errorCount: summary.errors.length,
    })

    return NextResponse.json({ success: true, data: summary })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.error("[cron-cron-continuity] 整体失败", { traceId, error: msg })

    await writeAuditLog({
      actor: ACTOR,
      action: "maintenance.cron-continuity.failed",
      targetType: "cron-continuity",
      targetId: traceId,
      detail: `连续性对账 cron 失败: ${msg}`,
      riskLevel: "high",
      workspaceId: SYSTEM_WORKSPACE_ID,
      contextSnapshot: { traceId, error: msg, partialSummary: summary },
    }).catch(() => {})

    // cron 失败返回 200,避免 Vercel/Docker 反复重试(参 memory-distill 模式)
    return NextResponse.json(
      { success: false, error: { code: "CRON_CRON_CONTINUITY_FAILED", message: msg, traceId } },
      { status: 200 },
    )
  }
}
