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
  type BrowserSession,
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

/**
 * 本地最小 PlaywrightBrowserHandle 类型定义。
 *
 * 背景：openclaw-adapter 导出的 PlaywrightBrowserHandle 中 `browser: Browser`（来自 playwright-core），
 * 但 apps/web 未直接安装 playwright-core（pnpm 严格 node_modules），TypeScript 解析 `Browser` 类型失败，
 * 导致整个 PlaywrightBrowserHandle 被收窄为 never，.browser 属性访问报错。
 *
 * 方案：参考 apps/web/src/app/api/browser/profiles/[id]/session/route.ts 的惯例，
 * 在 apps/web 集成层用本地结构化类型替代，仅声明实际使用的 close() 方法。
 * openclaw-adapter 运行时仍然是真实的 Playwright Browser 实例，类型收窄不影响运行时行为。
 */
interface LocalPlaywrightBrowserHandle {
  browser: { close: () => Promise<void> }
  port: number
  cdpHttpEndpoint: string
}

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
  //    用本地最小类型 LocalPlaywrightBrowserHandle 声明（避免 playwright-core 类型解析失败）；
  //    createPlaywrightBrowser 运行时返回真实 PlaywrightBrowserHandle，结构兼容。
  let browserHandle: LocalPlaywrightBrowserHandle | null = null
  const sessionManager = createSessionManager({
    createSession: async (profile) => {
      // 懒加载浏览器实例（避免每次任务都启动新浏览器）
      if (!browserHandle) {
        browserHandle = (await createPlaywrightBrowser()) as unknown as LocalPlaywrightBrowserHandle
      }
      // 从代理池获取当前任务的代理 URL
      const proxyUrl = proxyRouter.selectProxy(envelope)
      return createPlaywrightSession({
        // createPlaywrightBrowser 返回 PlaywrightBrowserHandle { browser: Browser, port, cdpHttpEndpoint }
        // 这里必须取出内层 .browser 字段传给 createPlaywrightSession，否则 browser.newContext 不存在
        browser: browserHandle.browser as never,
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
        // I1 修复（断链 1）：ExecutionEvent 必须携带 traceId，贯穿派发→执行→审计全链路
        // ExecutionEventSchema 顶层无 traceId 字段（schema 未扩展），
        // 保守策略：将 traceId 放入 payload 内（payload 是 Record<string, unknown>），
        //   - 运行时可通过 event.payload.traceId 读取
        //   - AuditLog 仍以顶层 traceId 记录（I1 断链 2 已修复）
        //   - 后续若 ExecutionEventSchema 扩展 traceId 顶层字段，可平滑迁移
        payload.traceId = envelope.traceId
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

    // 8.1 持久化 receipts
    // I1 修复（断链 3）：传入 envelope.traceId，避免依赖 DB 重读 SearchTask
    if (result.receipts.length > 0) {
      await persistReceipts(taskId, workspaceId, result.receipts, envelope.traceId).catch((err) => {
        logger.error("[execute-search-task] persistReceipts 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.2 持久化 evidence
    // I1 修复（断链 3）：同样传入 envelope.traceId，与 persistReceipts 保持一致
    if (result.evidencePack) {
      await persistEvidence(taskId, workspaceId, result.evidencePack, envelope.traceId).catch((err) => {
        logger.error("[execute-search-task] persistEvidence 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.3 更新 SearchTask 终态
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

    // 8.4 写 execution summary 审计
    const actor = (await actorFromSession().catch(() => null)) ?? "system"
    // I1 修复（断链 2）：traceId 必须作为 AuditLog 顶层字段，与 chat-search-bridge.ts:157 对齐
    // 原代码把 traceId 放在 contextSnapshot 内部，导致按顶层 traceId 查询审计链路时断链
    void writeAuditLog({
      actor,
      action: "search.task.executed",
      targetType: "search_task",
      targetId: taskId,
      detail: `status=${result.summary.status} engineType=${result.summary.engineType} sourceUrls=${result.summary.sourceUrls.length}`,
      riskLevel: result.summary.status === "success" ? "low" : "medium",
      workspaceId,
      workflowRunId: envelope.workflowRunId ?? undefined,
      // 顶层 traceId（权威字段，便于审计查询）
      traceId,
      contextSnapshot: {
        // 保留在 contextSnapshot 作为冗余（向后兼容已有查询）
        traceId,
        summaryId: result.summary.summaryId,
        evidencePackId: result.evidencePack?.evidencePackId,
        attempts: 1,
      },
    }).catch((auditErr) => {
      // I1 配套：禁止 .catch(() => {}) 静默吞错
      logger.error("[execute-search-task] search.task.executed 审计写入失败", {
        error: auditErr instanceof Error ? auditErr.message : String(auditErr),
        taskId,
        traceId,
      })
    })
  } catch (err) {
    logger.error("[execute-search-task] BrowserRuntime.execute 抛错", {
      taskId,
      error: err instanceof Error ? err.message : String(err),
    })
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: "failed",
        lastFailureReason: "network_error",
        lastErrorMessage: err instanceof Error ? err.message : String(err),
        completedAt: new Date(),
      },
    })
  } finally {
    // Phase 2.1: 清理浏览器实例（避免内存泄漏）
    // browserHandle 在 createSession 闭包内被赋值，TypeScript 在 try/finally 中
    // 保守收窄为初始值 null，导致 ?. / 三元访问 .browser 时报 never。
    // 用显式类型断言恢复完整类型，再安全访问 .browser.close()。
    const handle: LocalPlaywrightBrowserHandle | null = browserHandle as LocalPlaywrightBrowserHandle | null
    const browserToClose = handle ? handle.browser : null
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
  // I1 修复（断链 3）：直接传入 envelope.traceId，避免依赖 DB 重读 SearchTask
  // 原代码从 DB 重读 traceId，在 SearchTask 创建与 receipt 落库之间若异常则 traceId 链路断裂
  envelopeTraceId?: string,
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    // 不再 select traceId（用 envelopeTraceId 替代）
    select: { id: true, workflowRunId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistReceipts: SearchTask 不存在", { taskId })
    return
  }

  // 优先用 envelope.traceId（权威），回退到 DB 查询（向后兼容）
  const traceId = envelopeTraceId ?? (await prisma.searchTask.findUnique({ where: { taskId }, select: { traceId: true } }))?.traceId
  if (!traceId) {
    logger.warn("[execute-search-task] persistReceipts: traceId 缺失，receipt 将不带 traceId", { taskId })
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
          traceId: traceId ?? "",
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
  // I1 修复（断链 3）：直接传入 envelope.traceId，避免依赖 DB 重读 SearchTask
  // 原代码从 DB 重读 traceId，在 SearchTask 创建与 evidence 落库之间若异常则 traceId 链路断裂
  envelopeTraceId?: string,
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    // 不再 select traceId（用 envelopeTraceId 替代）
    select: { id: true, workflowRunId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistEvidence: SearchTask 不存在", { taskId })
    return
  }

  // 优先用 envelope.traceId（权威），回退到 DB 查询（向后兼容）
  const traceId = envelopeTraceId ?? (await prisma.searchTask.findUnique({ where: { taskId }, select: { traceId: true } }))?.traceId
  if (!traceId) {
    logger.warn("[execute-search-task] persistEvidence: traceId 缺失，evidence 将不带 traceId", { taskId })
  }

  const fallbackRunId = task.workflowRunId ?? ""

  await prisma.searchEvidenceRecord.upsert({
    where: { searchTaskId: task.id },
    create: {
      evidencePackId: pack.evidencePackId,
      searchTaskId: task.id,
      workspaceId,
      workflowRunId: pack.workflowRunId || fallbackRunId,
      traceId: traceId ?? "",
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
 * Stub BrowserSession：仅支持 L0 静态路径 + L3 人工接管。
 * 真实生产：应在 deps.createSession 中拉起 playwright/patchright BrowserContext。
 *
 * P2 #9：profile（BrowserSessionProfile）被接收并保留，供后续 BrowserContext 创建时使用
 *         cookieScopes / userAgent / javaScriptEnabled 等配置。
 */
function createStubSession(sessionId: string, profile?: unknown): BrowserSession {
  return {
    sessionId,
    currentUrl: undefined,
    proxyUrl: undefined,
    close: async () => {},
    goto: async () => {},
    getContent: async () => ({
      url: "",
      title: "",
      html: "",
      statusCode: 0,
      headers: {},
    }),
    click: async () => {},
    fill: async () => {},
    listInputs: async () => [],
    listClickables: async () => [],
    waitForSelector: async () => {},
    screenshot: async () => "",
    // profile 引用保留供真实生产 BrowserContext 工厂读取
    ...(profile ? { _profile: profile as never } : {}),
  } as unknown as BrowserSession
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
