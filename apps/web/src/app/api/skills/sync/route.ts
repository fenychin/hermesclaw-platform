/**
 * POST /api/skills/sync
 * 从 OpenClaw Runtime（clawhub）拉取技能清单，物化进当前工作空间的 Skill 表。
 *
 * 打通原理：/brain/skills 页面与对话技能选择器（/api/skills/list）本就同源
 * （同一张 Skill 表），clawhub 技能一旦落库，两条链路无需任何前端改动即可见；
 * 对话挂载注入（chat-route-service P1 通道）按 skillMdContent 注入 SKILL.md 全文。
 *
 * 请求体（可选 JSON）：{ includeBundled?: boolean; includeDisabled?: boolean }
 *
 * 执行模式（2026-09-10）：
 *   含内置全量同步需逐技能 spawn CLI 读取源（实测 ~15s/个，54 个约 7 分钟），
 *   同步阻塞会击穿反代超时（60s）导致前端报错但后端白跑。改为受理即返：
 *   POST 立即返回 { accepted, async: true }，任务在进程内后台执行；
 *   GET 同路径轮询进度（模块级状态，standalone 单进程可靠）。
 *   upsert 幂等，进程重启中断后重跑即续。
 *
 * 门禁：withRBAC('MEMBER') + Automation Gate L2 + AuditLog（与 skill.install 对齐）。
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { syncClawhubSkillsToWorkspace, type ClawhubSyncResult } from "@/lib/server/clawhub-sync"
import { logger } from "@/lib/logger"

/** 后台同步任务状态（模块级单例，经 globalThis 跨 HMR 存活） */
interface SyncJobState {
  running: boolean
  workspaceId: string | null
  includeBundled: boolean
  startedAt: number | null
  lastResult: ClawhubSyncResult | null
  lastError: string | null
}

const g = globalThis as unknown as { __clawhubSyncJob?: SyncJobState }
const syncJob: SyncJobState = (g.__clawhubSyncJob ??= {
  running: false,
  workspaceId: null,
  includeBundled: false,
  startedAt: null,
  lastResult: null,
  lastError: null,
})

/** GET /api/skills/sync — 轮询后台同步进度（跨工作空间结果不泄露） */
export const GET = withRBAC(async (_request: Request, ctx: WorkspaceContext) => {
  const mine = syncJob.running && syncJob.workspaceId === ctx.workspaceId
  return successResponse({
    running: mine,
    includeBundled: mine ? syncJob.includeBundled : false,
    startedAt: mine ? syncJob.startedAt : null,
    lastResult: !syncJob.running && syncJob.workspaceId === ctx.workspaceId ? syncJob.lastResult : null,
    lastError: !syncJob.running && syncJob.workspaceId === ctx.workspaceId ? syncJob.lastError : null,
  })
}, "MEMBER")

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  // 已有任务在跑（同一工作空间）直接拒绝，避免并发重复同步
  if (syncJob.running && syncJob.workspaceId === ctx.workspaceId) {
    return Response.json(
      { error: "同步任务进行中，请稍候（可刷新列表查看进度）" },
      { status: 409 }
    )
  }

  const actor = await actorFromSession()
  const auditEntry = await createAuditEntry({
    actor, action: "skill.sync", targetType: "skill", targetId: "batch",
    detail: "从 OpenClaw Runtime 同步技能", riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    automationLevel: "L2", triggeredBy: "user"
  })

  // 审批门禁 — 技能同步必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: 'L2',
    riskLevel: 'medium',
    confirmed: false,
    actionName: '同步技能',
  })
  if (!gate.ok) {
    await updateAuditEntry({ auditId: auditEntry.auditId, status: 'failed', detail: '审批门禁未通过' })
    return gate.response
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    body = {}
  }
  const includeBundled = typeof body.includeBundled === "boolean" ? body.includeBundled : undefined
  const includeDisabled = typeof body.includeDisabled === "boolean" ? body.includeDisabled : undefined

  // 受理即返：后台执行，前端经 GET 轮询进度
  syncJob.running = true
  syncJob.workspaceId = ctx.workspaceId
  syncJob.includeBundled = includeBundled === true
  syncJob.startedAt = Date.now()
  syncJob.lastResult = null
  syncJob.lastError = null

  void syncClawhubSkillsToWorkspace({
    workspaceId: ctx.workspaceId,
    includeBundled,
    includeDisabled,
  })
    .then(async (result) => {
      syncJob.lastResult = result
      const detail =
        `同步完成：扫描 ${result.total}，新增 ${result.created}，更新 ${result.updated}，` +
        `下线 ${result.deactivated}，冲突 ${result.conflict}，失败 ${result.failures.length}`
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail })
    })
    .catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err)
      syncJob.lastError = msg
      logger.error("POST /api/skills/sync: 后台任务失败", { error: msg })
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: msg })
    })
    .finally(() => {
      syncJob.running = false
    })

  return successResponse({ accepted: true, async: true, startedAt: syncJob.startedAt })
}, "MEMBER")
