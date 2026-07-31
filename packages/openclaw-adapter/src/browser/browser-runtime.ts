/**
 * Browser Runtime — 统一浏览器执行入口
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * - 只接收 SearchTaskEnvelope，不接收前端自由 JSON
 * - 内部分层降级：static fast path → playwright-stealth → patchright → 人工接管
 * - 每阶段 emit BrowserRuntimeEvent，可映射为 ExecutionEvent 与 AuditLog
 */

import type {
  SearchActionReceipt,
  SearchEngineType,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import { SEARCH_CONTRACT_VERSION } from "@hermesclaw/event-contracts"
import type {
  BrowserRuntimeDeps,
  BrowserRuntimeEvent,
  BrowserRuntimeResult,
  EngineResult,
} from "./types"

export type {
  BrowserRuntimeDeps,
  BrowserRuntimeResult,
  BrowserRuntimeEvent,
} from "./types"

export interface BrowserRuntime {
  execute(task: SearchTaskEnvelope): Promise<BrowserRuntimeResult>
}

const RUNTIME_ID = "openclaw-browser-runtime"

export function createBrowserRuntime(deps: BrowserRuntimeDeps): BrowserRuntime {
  return {
    async execute(task): Promise<BrowserRuntimeResult> {
      const events: BrowserRuntimeEvent[] = []
      const receipts: SearchActionReceipt[] = []
      const startedAt = Date.now()

      function emit(event: BrowserRuntimeEvent) {
        events.push(event)
        deps.emitEvent?.(event)
      }

      // 0. 审批状态前置检查
      if (task.approvalStatus === "pending") {
        const receipt = deps.receiptWriter.writeReceipt({
          task,
          engineType: task.engineType,
          outcome: "failure",
          sourceUrls: [],
          failureReason: "approval_denied",
          errorMessage: "任务未通过审批，拒绝执行",
          durationMs: 0,
        })
        receipts.push(receipt)
        const summary = buildSummary(task, "failed", task.engineType, [], "approval_denied", "任务未通过审批", startedAt)
        const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: [] })
        emit(makeEvent("tool.call.failed", task, "failed", { stage: "approval-check", failureReason: "approval_denied" }, "approval_denied"))
        return { summary, receipts, evidencePack, events }
      }

      emit(makeEvent("tool.call.started", task, "started", { stage: "browser-runtime", engineType: task.engineType }))

      // 1. Static fast path（如果 plan 允许且不需要浏览器）
      if (deps.staticEngine && !task.plan.requiresBrowser) {
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "static-fast-path", engineId: deps.staticEngine.id }))
        const staticResult = await deps.staticEngine.execute(task, {} as never)
        const staticReceipt = resultToReceipt(task, deps.staticEngine.id, staticResult)
        receipts.push(staticReceipt)
        if (staticResult.success) {
          const snippets = staticResult.results ?? []
          const srcUrls = collectSourceUrls(staticReceipt.sourceUrls, snippets)
          const summary = buildSummary(task, "success", mapEngineId(deps.staticEngine.id, task.engineType), srcUrls, undefined, "静态路径执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "static-fast-path", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "static-fast-path-fallback", failureReason: staticResult.failureReason }))
      }

      // 2. Playwright Stealth（L1）
      emit(makeEvent("tool.call.progress", task, "progress", { stage: "playwright-stealth", engineId: deps.primaryEngine.id }))

      // P1 #5：在创建 session 前调用 ProxyRouter.selectProxy 选择代理 URL
      // 缺省时返回 undefined（直连），符合当前 L0 优先阶段
      const proxyUrl = deps.proxyRouter?.selectProxy(task)
      if (proxyUrl) {
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "proxy-router-selected", proxyUrl: redactProxyUrl(proxyUrl) }))
      }

      const session = await deps.sessionManager.createSession(
        task.browserSessionProfile ?? {
          sessionId: `sess-${crypto.randomUUID()}`,
          isolated: true,
          javaScriptEnabled: true,
          allowedCookieDomains: [],
        }
      )
      // P1 #5：把 proxyUrl 写入 session，供 session factory 在后续 BrowserContext 创建时读取
      if (proxyUrl && session) {
        ;(session as { proxyUrl?: string }).proxyUrl = proxyUrl
      }

      try {
        const l1Result = await deps.primaryEngine.execute(task, session)
        const l1Receipt = resultToReceipt(task, deps.primaryEngine.id, l1Result)
        receipts.push(l1Receipt)

        if (l1Result.success) {
          const snippets = l1Result.results ?? []
          const srcUrls = collectSourceUrls(l1Receipt.sourceUrls, snippets)
          const summary = buildSummary(task, "success", mapEngineId(deps.primaryEngine.id, task.engineType), srcUrls, undefined, "L1 引擎执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "playwright-stealth", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 检测到 anti-bot 或解析失败 → 降级到 L2
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "patchright-fallback", failureReason: l1Result.failureReason }))

        // 3. Patchright（L2）
        const l2Result = await deps.fallbackEngine.execute(task, session)
        const l2Receipt = resultToReceipt(task, deps.fallbackEngine.id, l2Result)
        receipts.push(l2Receipt)

        if (l2Result.success) {
          const snippets = l2Result.results ?? []
          const srcUrls = collectSourceUrls(l2Receipt.sourceUrls, snippets)
          const summary = buildSummary(task, "success", mapEngineId(deps.fallbackEngine.id, task.engineType), srcUrls, undefined, "L2 引擎执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "patchright", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 4. 人工接管
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "captcha-handoff", failureReason: l2Result.failureReason }))
        const handoffReason = l2Result.failureReason ?? "parse_failed"
        const handoffResult = await deps.captchaHandoff.requestHandoff(task, handoffReason, {
          url: l2Result.pageContent?.url,
          screenshot: l2Result.pageContent?.screenshot,
          htmlSnapshot: l2Result.pageContent?.html,
          message: l2Result.errorMessage ?? "自动引擎无法绕过 anti-bot",
        })

        const handoffReceipt = deps.receiptWriter.writeReceipt({
          task,
          engineType: task.engineType,
          outcome: handoffResult.handled ? "success" : "failure",
          sourceUrls: handoffResult.pageContent ? [handoffResult.pageContent.url] : [],
          screenshot: handoffResult.pageContent?.screenshot,
          htmlSnapshot: handoffResult.pageContent?.html,
          failureReason: handoffResult.handled ? undefined : (handoffResult.failureReason ?? handoffReason),
          errorMessage: handoffResult.message,
          durationMs: Date.now() - startedAt,
        })
        receipts.push(handoffReceipt)

        if (handoffResult.handled && handoffResult.pageContent) {
          const snippets = deps.entityExtractor.extract(handoffResult.pageContent, task.target)
          const srcUrls = collectSourceUrls(handoffReceipt.sourceUrls, snippets)
          const summary = buildSummary(task, "success", task.engineType, srcUrls, undefined, "人工接管后执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "captcha-handoff", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 全部失败
        const finalReason = handoffResult.failureReason ?? l2Result.failureReason ?? "parse_failed"
        const summary = buildSummary(task, "failed", task.engineType, [], finalReason, handoffResult.message ?? "所有引擎与人工接管均失败", startedAt)
        const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: [] })
        emit(makeEvent("tool.call.failed", task, "failed", { stage: "all-engines-failed", failureReason: finalReason }, finalReason))
        return { summary, receipts, evidencePack, events }
      } finally {
        await deps.sessionManager.releaseSession(session)
      }
    },
  }

  function resultToReceipt(task: SearchTaskEnvelope, engineId: string, result: EngineResult): SearchActionReceipt {
    // 合并 pageContent.url 与 results 中解析出来的真实搜索结果 URL
    // 修复：之前只放 SERP 本身 URL，导致 evidencePack 没有真实来源链接
    const urls: string[] = []
    const seen = new Set<string>()
    if (result.pageContent?.url) {
      seen.add(result.pageContent.url)
      urls.push(result.pageContent.url)
    }
    for (const r of result.results ?? []) {
      if (r.url && !seen.has(r.url)) {
        seen.add(r.url)
        urls.push(r.url)
      }
    }
    return deps.receiptWriter.writeReceipt({
      task,
      engineType: mapEngineId(engineId, task.engineType),
      outcome: result.success ? "success" : "failure",
      sourceUrls: urls,
      screenshot: result.pageContent?.screenshot,
      htmlSnapshot: result.pageContent?.html,
      failureReason: result.failureReason,
      errorMessage: result.errorMessage,
      durationMs: result.durationMs,
    })
  }

  /**
   * 合并 receipt.sourceUrls（页面级）+ snippets.url（每条搜索结果 URL）并去重。
   * 作为 summary.sourceUrls 与 evidencePack.sourceUrls 的权威来源集合。
   */
  function collectSourceUrls(receiptUrls: string[] | undefined, snippets: { url?: string }[]): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const u of receiptUrls ?? []) {
      if (u && !seen.has(u)) { seen.add(u); out.push(u) }
    }
    for (const s of snippets) {
      if (s.url && !seen.has(s.url)) { seen.add(s.url); out.push(s.url) }
    }
    return out
  }

  function mapEngineId(engineId: string, fallbackEngineType: SearchEngineType): SearchEngineType {
    switch (engineId) {
      case "static-fast-path":
        return "general"
      case "playwright-stealth":
      case "patchright":
      default:
        return fallbackEngineType
    }
  }

  function buildSummary(
    task: SearchTaskEnvelope,
    status: SearchExecutionSummary["status"],
    engineType: SearchEngineType,
    sourceUrls: string[],
    failureReason?: SearchFailureReason,
    message?: string,
    startedAt?: number,
  ): SearchExecutionSummary {
    return {
      summaryId: `sum-${crypto.randomUUID()}`,
      taskId: task.taskId,
      workflowRunId: task.workflowRunId,
      traceId: task.traceId,
      status,
      engineType,
      sourceUrls,
      failureReason,
      message: message ?? (status === "success" ? "执行成功" : "执行失败"),
      startedAt: startedAt ? new Date(startedAt).toISOString() : new Date().toISOString(),
      completedAt: new Date().toISOString(),
      version: SEARCH_CONTRACT_VERSION,
    }
  }

  function makeEvent(
    eventType: BrowserRuntimeEvent["eventType"],
    task: SearchTaskEnvelope,
    status: BrowserRuntimeEvent["status"],
    payload: Record<string, unknown>,
    error?: string,
  ): BrowserRuntimeEvent {
    return {
      eventType,
      taskId: task.taskId,
      workflowRunId: task.workflowRunId,
      runtimeId: RUNTIME_ID,
      status,
      payload,
      error,
    }
  }
}

/**
 * 脱敏代理 URL：保留 scheme+host+port，隐藏用户/密码/token，避免审计日志泄露凭据。
 *   http://user:pass@host:port  →  http://***@host:port
 *   socks5://h:p@1.2.3.4:1080   →  socks5://***@1.2.3.4:1080
 */
function redactProxyUrl(raw: string): string {
  try {
    const u = new URL(raw)
    if (u.username || u.password) {
      return `${u.protocol}//***@${u.host}`
    }
    return raw
  } catch {
    return "<invalid-proxy-url>"
  }
}
