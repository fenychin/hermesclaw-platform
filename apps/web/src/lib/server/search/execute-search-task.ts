/**
 * Execute Search Task —— 串联 dispatch → BrowserRuntime → 持久化回写
 *
 * P0-#2 修复：
 * - dispatch 路由落 SearchTask 后，异步调用本模块
 * - 安装三引擎（L0/L1/L2）→ 注入 BrowserRuntime
 * - 真实执行 SearchTaskEnvelope，产出 SearchExecutionSummary + SearchActionReceipt[] + SearchEvidencePack
 * - 持久化回写：
 *   - 每个 receipt → prisma.searchActionReceipt.create
 *   - evidencePack → prisma.searchEvidenceRecord.upsert
 *   - executionStatus / completedAt / lastFailureReason / attempts → prisma.searchTask.update
 * - 高危门禁：approvalStatus=pending 时拒绝执行（已在 BrowserRuntime 内置，但入口加双保险）
 * - 失败安全：runtime 抛错不阻断 dispatch 主流程（已通过 dispatch 落库），仅 console.error + 审计
 *
 * M11.2 修复：
 * - BrowserRuntime 内部 BrowserRuntimeEvent 类型允许 "tool.call.progress"，
 *   但 ExecutionEventSchema.EventTypeSchema 不接受。emitEvent 边界做一次映射：
 *   tool.call.progress → run.progress（同一 process 状态的合法等价）。
 *
 * 三域边界：apps/web 集成层（不侵入 OpenClaw 与 Hermes 核心）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
  installBrowserEngines,
  hasFullBrowserStack,
  createPlaywrightBrowser,
  createPlaywrightSession,
  emitEvent,
  type BrowserRuntime,
} from "@hermesclaw/openclaw-adapter"
import type {
  SearchActionReceipt,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchTaskEnvelope,
  ExecutionEvent,
} from "@hermesclaw/event-contracts"
import crypto from "crypto"
import { createRealCaptchaHandoff } from "./captcha-handoff-impl"

type EnvelopeType = SearchTaskEnvelope

export interface ExecuteSearchTaskInput {
  taskId: string
  envelope: EnvelopeType
  workspaceId: string
  userId?: string
}

/**
 * 执行已派发的搜索任务。
 * 入口失败不抛错（仅记录错误），调用方应在 try/catch 之外推进。
 */
export async function executeSearchTask(input: ExecuteSearchTaskInput): Promise<void> {
  const { taskId, envelope, workspaceId, userId } = input
  const traceId = envelope.traceId

  // 0. 高危门禁双保险：approvalStatus=pending → 直接拒绝执行
  if (envelope.approvalStatus === "pending") {
    logger.warn("[execute-search-task] approvalStatus=pending 拒绝执行（双保险）", { taskId })
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: "failed",
        lastFailureReason: "approval_denied",
        lastErrorMessage: "高风险任务未通过审批",
        completedAt: new Date(),
      },
    })
    return
  }

  // 1. 安装三引擎（peer deps 缺失时降级到 L0 静态路径）
  const entityExtractor = createEntityExtractor()
  const installed = installBrowserEngines({ entityExtractor })
  if (!hasFullBrowserStack(installed)) {
    logger.warn("[execute-search-task] L1/L2 引擎不可用（依赖未安装），仅 L0 静态路径 + L3 人工接管可用", {
      installedIds: installed.installedIds,
    })
  }

  // 2. 主备引擎 fallback：L1/L2 任一缺失时回退到 L0 静态引擎
  const primaryEngine = installed.primary ?? installed.static
  const fallbackEngine = installed.fallback ?? installed.static

  // 3. ProxyRouter（P1 #5）：从活跃 LiveBrowserSession 收集 proxyUrl 作为代理池；
  //    无活跃 session 或 proxyUrl 为空时退化为无代理（直连），符合当前 L0 优先阶段。
  const proxyRouter = createProxyRouter({
    proxies: await collectActiveProxies(input.workspaceId),
  })

  // 4. SessionManager：Phase 2.1 真实 Playwright Session 工厂
  //    根据 envelope.browserSessionProfile 创建隔离的浏览器上下文
  //    Playwright Browser 类型从 playwright-core（runtime-only）派生；
  //    使用 ReturnType 同步推导；调用方在 finally 块通过 as 断言访问 .close()。
  let browserInstance: Awaited<ReturnType<typeof createPlaywrightBrowser>> | null = null
  const sessionManager = createSessionManager({
    createSession: async (profile) => {
      // 懒加载浏览器实例（避免每次任务都启动新浏览器）
      if (!browserInstance) {
        browserInstance = await createPlaywrightBrowser()
      }
      // 从代理池获取当前任务的代理 URL
      const proxyUrl = proxyRouter.selectProxy(envelope)
      return createPlaywrightSession({
        browser: browserInstance,
        profile,
        proxyUrl,
      })
    },
    destroySession: async (session) => {
      await session.close()
    },
  })

  // 5. CaptchaHandoff：真实实现（P0-#3 修复）
  const captchaHandoffImpl = createRealCaptchaHandoff()
  const captchaHandoff = {
    async requestHandoff(task: EnvelopeType, reason: unknown, evidence: unknown) {
      return captchaHandoffImpl.onHandoff(
        task,
        reason as never,
        evidence as never,
      )
    },
  }

  // 6. Receipt + Evidence
  const receiptWriter = createReceiptWriter()
  const evidencePackBuilder = createEvidencePackBuilder()

  // 7. 组装 BrowserRuntime
  const runtime: BrowserRuntime = createBrowserRuntime({
    primaryEngine,
    fallbackEngine,
    staticEngine: installed.static,
    sessionManager,
    proxyRouter,
    captchaHandoff: captchaHandoff as never,
    entityExtractor,
    receiptWriter,
    evidencePackBuilder,
    emitEvent: (event) => {
      try {
        // M11.2 映射：BrowserRuntime 内部 "tool.call.progress" 不在 EventTypeSchema 合法枚举内，
        // 边界处降级为 "run.progress"（合法等价）。
        const eventType: ExecutionEvent["eventType"] =
          event.eventType === "tool.call.progress" ? "run.progress" : event.eventType
        // M11.2 修正：ExecutionEvent 类型不含 error 字段，
        // 将 BrowserRuntime 内部 error 合并进 payload 传递。
        const { error: rawError, ...safeEvent } = event
        const payload: Record<string, unknown> = { ...safeEvent.payload }
        if (rawError !== undefined) {
          payload.error = rawError
        }
        emitEvent({
          eventId: `evt-${crypto.randomUUID()}`,
          taskId: safeEvent.taskId,
          workflowRunId: safeEvent.workflowRunId,
          runtimeId: safeEvent.runtimeId,
          eventType,
          status: safeEvent.status,
          timestamp: new Date().toISOString(),
          payload,
          version: "1.0.0",
        })
      } catch (err) {
        logger.warn("[execute-search-task] emitEvent 失败（不影响主流程）", {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
  })

  // 8. 执行 + 落库
  try {
    const result = await runtime.execute(envelope)

    // P2-2.1: 非阻塞 handoff — onHandoff 返回 failureReason=handoff_pending 时,
    // SearchTask 已被 onHandoff 置为 handoff_pending; 此处不可覆盖为 failed,
    // 且无 evidence/receipt 需持久化 (完成逻辑由 resolve 端点承接)。
    const isHandoffPending = result.summary.failureReason === "handoff_pending"

    // 8.1 持久化 receipts (handoff_pending 时跳过 — receipt 由 runtime 写了 failure receipt,
    //     但 captured content 不在此处; 跳过避免覆盖 handoff_pending 状态相关字段)
    if (result.receipts.length > 0 && !isHandoffPending) {
      await persistReceipts(taskId, workspaceId, result.receipts).catch((err) => {
        logger.error("[execute-search-task] persistReceipts 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.2 持久化 evidence (handoff_pending 时跳过 — evidence 由 resolve 端点在用户提交 captured content 后写入)
    if (result.evidencePack && !isHandoffPending) {
      await persistEvidence(taskId, workspaceId, result.evidencePack).catch((err) => {
        logger.error("[execute-search-task] persistEvidence 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.3 更新 SearchTask 终态
    //     P2-2.1: handoff_pending 时仅 increment attempts, 不覆盖 executionStatus/completedAt
    if (isHandoffPending) {
      await prisma.searchTask.update({
        where: { taskId },
        data: {
          attempts: { increment: 1 },
        },
      })
    } else {
      const finalStatus = mapSummaryToExecutionStatus(result.summary.status)
      await prisma.searchTask.update({
        where: { taskId },
        data: {
          executionStatus: finalStatus,
          lastFailureReason: result.summary.failureReason ?? null,
          lastErrorMessage: result.summary.failureReason ? result.summary.message : null,
          attempts: { increment: 1 },
          completedAt: new Date(result.summary.completedAt),
        },
      })
    }

    // 8.4 写 execution summary 审计
    const actor = (await actorFromSession().catch(() => null)) ?? "system"
    const auditAction = isHandoffPending ? "search.task.handoff_pending" : "search.task.executed"
    const auditDetail = isHandoffPending
      ? `status=handoff_pending engineType=${result.summary.engineType} — 等待用户在 resolve 端点完成接管`
      : `status=${result.summary.status} engineType=${result.summary.engineType} sourceUrls=${result.summary.sourceUrls.length}`
    const auditRisk = isHandoffPending
      ? "medium" as const
      : (result.summary.status === "success" ? "low" : "medium") as "low" | "medium"
    void writeAuditLog({
      actor,
      action: auditAction,
      targetType: "search_task",
      targetId: taskId,
      detail: auditDetail,
      riskLevel: auditRisk,
      workspaceId,
      workflowRunId: envelope.workflowRunId ?? undefined,
      traceId,
      contextSnapshot: {
        summaryId: result.summary.summaryId,
        evidencePackId: result.evidencePack?.evidencePackId,
        attempts: 1,
        ...(isHandoffPending ? { handoffPending: true } : {}),
      },
    }).catch(() => {})
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    logger.error("[execute-search-task] BrowserRuntime.execute 抛错", {
      taskId,
      error: errorMessage,
    })
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: "failed",
        lastFailureReason: "network_error",
        lastErrorMessage: errorMessage,
        completedAt: new Date(),
      },
    })

    // P1-1.4 修复(2026-07-17): 失败路径补写 AuditLog(search.task.failed)
    // 此前仅成功路径(L224-239)写 search.task.executed, 失败 catch 块只更新状态,
    // 导致执行失败事件在审计链路上是空白。符合 AGENTS §6.2 "所有 task 操作必须写 AuditLog"。
    // 失败审计不可静默吞掉写入错误(用户决策: "拒绝请求必须产出可审计的拒绝原因,不能静默 fallback"),
    // 写入失败时降级为 logger.warn, 确保可观测。
    const failureActor = (await actorFromSession().catch(() => null)) ?? "system"
    void writeAuditLog({
      actor: failureActor,
      action: "search.task.failed",
      targetType: "search_task",
      targetId: taskId,
      detail: `failureReason=network_error error=${errorMessage.slice(0, 500)}`,
      riskLevel: "high",
      workspaceId,
      workflowRunId: envelope.workflowRunId ?? undefined,
      traceId,
      contextSnapshot: {
        failureReason: "network_error",
        error: errorMessage.slice(0, 1000),
        stage: "browser_runtime_execute",
      },
    }).catch((auditErr) => {
      logger.warn("[execute-search-task] search.task.failed AuditLog 写入失败", {
        taskId,
        workflowRunId: envelope.workflowRunId ?? null,
        traceId,
        auditError: auditErr instanceof Error ? auditErr.message : String(auditErr),
      })
    })
  } finally {
    // Phase 2.1: 清理浏览器实例（避免内存泄漏）
    // Playwright Browser 类型在编辑器 IDE 中可能折叠为 never（playwright-core 解析失败）；
    // 这里用 unknown 断言收窄到带 close() 的结构类型，确保 finally 块始终能正确关闭浏览器。
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const browserToClose: { close: () => Promise<void> } | null = browserInstance as any
    if (browserToClose) {
      try {
        await browserToClose.close()
      } catch (err) {
        logger.warn("[execute-search-task] 浏览器实例关闭失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }
}

function mapSummaryToExecutionStatus(
  status: SearchExecutionSummary["status"],
): string {
  switch (status) {
    case "success":
      return "succeeded"
    case "partial":
      return "succeeded"
    case "failed":
      return "failed"
    case "cancelled":
      return "cancelled"
    default:
      return "failed"
  }
}

async function persistReceipts(
  taskId: string,
  workspaceId: string,
  receipts: SearchActionReceipt[],
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    select: { id: true, workflowRunId: true, traceId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistReceipts: SearchTask 不存在", { taskId })
    return
  }

  // SearchActionReceipt.workflowRunId 在 Prisma schema 上是非空字段；
  // 独立搜索任务（workflowRunId=null）用空字符串占位，并通过 AuditLog.workflowRunId 真正追溯。
  const fallbackRunId = task.workflowRunId ?? ""

  await prisma.$transaction(
    receipts.map((r) =>
      prisma.searchActionReceipt.create({
        data: {
          receiptId: r.receiptId,
          searchTaskId: task.id,
          workspaceId,
          workflowRunId: r.workflowRunId || fallbackRunId,
          traceId: task.traceId,
          engineType: r.engineType,
          outcome: r.outcome,
          executedAt: new Date(r.executedAt),
          sourceUrls: JSON.stringify(r.sourceUrls ?? []),
          failureReason: r.failureReason ?? null,
          errorMessage: r.errorMessage ?? null,
          durationMs: r.durationMs ?? null,
          version: r.version,
        },
      }),
    ),
  )
}

async function persistEvidence(
  taskId: string,
  workspaceId: string,
  pack: SearchEvidencePack,
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    select: { id: true, workflowRunId: true, traceId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistEvidence: SearchTask 不存在", { taskId })
    return
  }

  const fallbackRunId = task.workflowRunId ?? ""

  await prisma.searchEvidenceRecord.upsert({
    where: { searchTaskId: task.id },
    create: {
      evidencePackId: pack.evidencePackId,
      searchTaskId: task.id,
      workspaceId,
      workflowRunId: pack.workflowRunId || fallbackRunId,
      traceId: task.traceId,
      sourceUrls: JSON.stringify(pack.sourceUrls ?? []),
      resultSnippets: JSON.stringify(pack.resultSnippets ?? []),
      generatedAt: new Date(pack.generatedAt),
      version: pack.version,
    },
    update: {
      sourceUrls: JSON.stringify(pack.sourceUrls ?? []),
      resultSnippets: JSON.stringify(pack.resultSnippets ?? []),
      generatedAt: new Date(pack.generatedAt),
      version: pack.version,
    },
  })
}

/**
 * P1 #5：从 workspace 活跃 LiveBrowserSession 收集 proxyUrl 作为代理池。
 * - 仅取 status=running / idle 的 session
 * - 去重
 * - 失败时静默返回空数组（不阻塞执行）
 */
async function collectActiveProxies(workspaceId: string): Promise<string[]> {
  try {
    const sessions = await prisma.liveBrowserSession.findMany({
      where: {
        workspaceId,
        status: { in: ["running", "idle"] },
        proxyUrl: { not: null },
      },
      select: { proxyUrl: true },
      take: 10,
    })
    const urls = sessions
      .map((s) => s.proxyUrl)
      .filter((u): u is string => Boolean(u))
    return Array.from(new Set(urls))
  } catch {
    return []
  }
}
