/**
 * BrowserRuntime 集成测试 —— L0→L1→L2→L3 降级链路验证
 *
 * 使用 mock 浏览器引擎和 session，验证 BrowserRuntime 的分层降级逻辑：
 * - L0 Static 成功 → 直接返回
 * - L0 Static 失败 → L1 Playwright → 成功
 * - L1 失败（anti-bot） → L2 Patchright → 成功
 * - L1 + L2 均失败 → L3 人工接管
 * - 全部失败 → 返回 failed
 *
 * 三域原则：OpenClaw Execution Runtime
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { createBrowserRuntime } from "../browser-runtime"
import { createSessionManager } from "../session-manager"
import type {
  BrowserEngine,
  BrowserSession,
  BrowserRuntimeDeps,
  EntityExtractor,
  ReceiptWriter,
  EvidencePackBuilder,
  CaptchaHandoff,
  SessionManager,
  ProxyRouter,
  EngineResult,
  BrowserPageContent,
} from "../types"
import type {
  SearchTaskEnvelope,
  SearchActionReceipt,
  SearchEvidencePack,
} from "@hermesclaw/event-contracts"

// ─── 测试工具：构造最小 SearchTaskEnvelope ───────────────────────────────

function makeEnvelope(overrides: Partial<SearchTaskEnvelope> = {}): SearchTaskEnvelope {
  return {
    taskId: `task-${crypto.randomUUID()}`,
    workflowRunId: `run-${crypto.randomUUID()}`,
    workspaceId: "ws-test",
    industryId: "trade",
    agentId: "agent-a1",
    actionType: "search",
    input: { query: "test query" },
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: `idem-${crypto.randomUUID()}`,
    callbackTarget: "test",
    policySnapshotVersion: "1.0",
    version: "1.0",
    target: { query: "test query" },
    plan: {
      requiresBrowser: false,
      timeoutMs: 10_000,
      maxRetries: 1,
    },
    approvalStatus: "approved",
    ...overrides,
  }
}

// ─── Mock 工厂 ──────────────────────────────────────────────────────────

function makePageContent(url = "https://example.com", html = "<html><body>test</body></html>"): BrowserPageContent {
  return {
    url,
    title: "Test Page",
    html,
    statusCode: 200,
    headers: { "content-type": "text/html" },
  }
}

function makeEngineResult(overrides: Partial<EngineResult> = {}): EngineResult {
  return {
    success: true,
    results: [{ url: "https://example.com", title: "Test", snippet: "test snippet" }],
    pageContent: makePageContent(),
    durationMs: 100,
    ...overrides,
  }
}

function makeMockEngine(id: string, result: EngineResult): BrowserEngine {
  return {
    id,
    execute: vi.fn().mockResolvedValue(result),
  }
}

function makeMockSession(): BrowserSession {
  return {
    sessionId: "sess-test",
    currentUrl: undefined,
    proxyUrl: undefined,
    close: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    getContent: vi.fn().mockResolvedValue(makePageContent()),
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn().mockResolvedValue(undefined),
    listInputs: vi.fn().mockResolvedValue([]),
    listClickables: vi.fn().mockResolvedValue([]),
    screenshot: vi.fn().mockResolvedValue(""),
  }
}

function makeMockSessionManager(session: BrowserSession): SessionManager {
  return {
    createSession: vi.fn().mockResolvedValue(session),
    releaseSession: vi.fn().mockResolvedValue(undefined),
  }
}

function makeMockReceiptWriter(): ReceiptWriter {
  return {
    writeReceipt: vi.fn().mockReturnValue({
      receiptId: `rcpt-${crypto.randomUUID()}`,
      taskId: "task-test",
      workflowRunId: "run-test",
      engineType: "general",
      outcome: "success",
      sourceUrls: [],
      durationMs: 100,
    } as SearchActionReceipt),
  }
}

function makeMockEvidencePackBuilder(): EvidencePackBuilder {
  return {
    buildPack: vi.fn().mockReturnValue({
      evidencePackId: `ev-${crypto.randomUUID()}`,
      taskId: "task-test",
      sourceUrls: [],
      resultSnippets: [],
      generatedAt: new Date().toISOString(),
      version: "1.0",
    } as SearchEvidencePack),
  }
}

function makeMockCaptchaHandoff(handled = true): CaptchaHandoff {
  return {
    requestHandoff: vi.fn().mockResolvedValue({
      handled,
      pageContent: handled ? makePageContent() : undefined,
      message: handled ? "人工处理成功" : "人工拒绝",
    }),
  }
}

function makeMockEntityExtractor(): EntityExtractor {
  return {
    extract: vi.fn().mockReturnValue([
      { url: "https://example.com", title: "Test", snippet: "test snippet" },
    ]),
  }
}

function makeMockProxyRouter(proxyUrl?: string): ProxyRouter {
  return {
    selectProxy: vi.fn().mockReturnValue(proxyUrl),
  }
}

function makeDeps(overrides: Partial<BrowserRuntimeDeps> = {}): BrowserRuntimeDeps {
  const session = makeMockSession()
  return {
    primaryEngine: makeMockEngine("playwright-stealth", makeEngineResult()),
    fallbackEngine: makeMockEngine("patchright", makeEngineResult()),
    staticEngine: makeMockEngine("static-fast-path", makeEngineResult()),
    sessionManager: makeMockSessionManager(session),
    captchaHandoff: makeMockCaptchaHandoff(),
    entityExtractor: makeMockEntityExtractor(),
    receiptWriter: makeMockReceiptWriter(),
    evidencePackBuilder: makeMockEvidencePackBuilder(),
    proxyRouter: makeMockProxyRouter(),
    ...overrides,
  }
}

// ─── 测试用例 ───────────────────────────────────────────────────────────

describe("BrowserRuntime —— L0→L1→L2→L3 降级链路", () => {
  let deps: BrowserRuntimeDeps

  beforeEach(() => {
    deps = makeDeps()
  })

  it("L0 Static 成功 → 直接返回，不调用 L1/L2", async () => {
    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: false, timeoutMs: 10_000, maxRetries: 1 } })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("success")
    expect(deps.staticEngine!.execute).toHaveBeenCalled()
    // L1/L2 不应被调用（static 已成功）
    expect(deps.primaryEngine.execute).not.toHaveBeenCalled()
    expect(deps.fallbackEngine.execute).not.toHaveBeenCalled()
  })

  it("L0 Static 失败 + requiresBrowser=false → 降级到 L1 Playwright", async () => {
    const staticEngine = makeMockEngine("static-fast-path", makeEngineResult({
      success: false,
      failureReason: "parse_failed",
      errorMessage: "静态路径未提取到结果",
      results: [],
    }))
    deps = makeDeps({ staticEngine })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: false, timeoutMs: 10_000, maxRetries: 1 } })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("success")
    expect(staticEngine.execute).toHaveBeenCalled()
    expect(deps.primaryEngine.execute).toHaveBeenCalled()
  })

  it("L0 + L1 失败（anti-bot）→ 降级到 L2 Patchright", async () => {
    // requiresBrowser=true 时 static fast path 被跳过，直接走 L1
    const primaryEngine = makeMockEngine("playwright-stealth", makeEngineResult({
      success: false,
      failureReason: "cloudflare_challenge",
      errorMessage: "页面检测到 anti-bot 挑战",
    }))
    deps = makeDeps({ primaryEngine })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: true, timeoutMs: 10_000, maxRetries: 1 } })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("success")
    // requiresBrowser=true → static 不应被调用
    expect(deps.staticEngine!.execute).not.toHaveBeenCalled()
    expect(primaryEngine.execute).toHaveBeenCalled()
    expect(deps.fallbackEngine.execute).toHaveBeenCalled()
  })

  it("L0 + L1 + L2 均失败 → L3 人工接管", async () => {
    const staticEngine = makeMockEngine("static-fast-path", makeEngineResult({
      success: false,
      failureReason: "cloudflare_challenge",
      results: [],
    }))
    const primaryEngine = makeMockEngine("playwright-stealth", makeEngineResult({
      success: false,
      failureReason: "cloudflare_challenge",
    }))
    const fallbackEngine = makeMockEngine("patchright", makeEngineResult({
      success: false,
      failureReason: "captcha_required",
    }))
    const captchaHandoff = makeMockCaptchaHandoff(true)
    deps = makeDeps({ staticEngine, primaryEngine, fallbackEngine, captchaHandoff })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: true, timeoutMs: 10_000, maxRetries: 1 } })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("success")
    expect(captchaHandoff.requestHandoff).toHaveBeenCalled()
  })

  it("全部失败（含人工接管拒绝）→ 返回 failed", async () => {
    const staticEngine = makeMockEngine("static-fast-path", makeEngineResult({
      success: false,
      failureReason: "network_error",
      results: [],
    }))
    const primaryEngine = makeMockEngine("playwright-stealth", makeEngineResult({
      success: false,
      failureReason: "network_error",
    }))
    const fallbackEngine = makeMockEngine("patchright", makeEngineResult({
      success: false,
      failureReason: "network_error",
    }))
    const captchaHandoff = makeMockCaptchaHandoff(false)
    deps = makeDeps({ staticEngine, primaryEngine, fallbackEngine, captchaHandoff })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: true, timeoutMs: 10_000, maxRetries: 1 } })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("failed")
    expect(result.summary.failureReason).toBe("network_error")
  })

  it("approvalStatus=pending → 直接拒绝执行", async () => {
    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ approvalStatus: "pending" })

    const result = await runtime.execute(envelope)

    expect(result.summary.status).toBe("failed")
    expect(result.summary.failureReason).toBe("approval_denied")
    // 任何引擎都不应被调用
    expect(deps.staticEngine!.execute).not.toHaveBeenCalled()
    expect(deps.primaryEngine.execute).not.toHaveBeenCalled()
    expect(deps.fallbackEngine.execute).not.toHaveBeenCalled()
  })

  it("Session 生命周期：create → execute → release（无 destroySession 时调用 session.close）", async () => {
    const session = makeMockSession()
    // 使用真实的 createSessionManager（非 mock），不传 destroySession
    // → releaseSession 应回退到 session.close()
    const realSessionManager = createSessionManager({
      createSession: vi.fn().mockResolvedValue(session),
    })
    deps = makeDeps({ sessionManager: realSessionManager })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: true, timeoutMs: 10_000, maxRetries: 1 } })

    await runtime.execute(envelope)

    expect(session.close).toHaveBeenCalled()
  })

  it("ProxyRouter 被调用选择代理", async () => {
    const proxyRouter = makeMockProxyRouter("http://proxy:8080")
    deps = makeDeps({ proxyRouter })

    const runtime = createBrowserRuntime(deps)
    const envelope = makeEnvelope({ plan: { requiresBrowser: true, timeoutMs: 10_000, maxRetries: 1 } })

    await runtime.execute(envelope)

    expect(proxyRouter.selectProxy).toHaveBeenCalledWith(envelope)
  })
})
