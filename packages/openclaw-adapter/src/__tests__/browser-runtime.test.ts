import { describe, it, expect, vi } from "vitest"
import {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createCaptchaHandoff,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
} from "../browser"
import type { BrowserSession, EngineResult, BrowserPageContent } from "../browser"
import type { SearchTaskEnvelope, SearchActionReceipt } from "@hermesclaw/event-contracts"

function makeTask(overrides?: Partial<SearchTaskEnvelope>): SearchTaskEnvelope {
  return {
    taskId: "task-001",
    workflowRunId: "run-001",
    traceId: "trace-001",
    target: {
      query: "HermesClaw browser runtime",
      maxResults: 5,
    },
    plan: {
      stepIds: ["step-1"],
      enginePriority: ["general"],
      requiresBrowser: true,
      requiresApproval: false,
      timeoutMs: 30_000,
      allowFallback: true,
    },
    approvalStatus: "approved",
    riskLevel: "L2_medium",
    engineType: "general",
    version: "1.0.0",
    ...overrides,
  } as SearchTaskEnvelope
}

function makeMockSession(): BrowserSession {
  return {
    sessionId: "sess-001",
    close: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    getContent: vi.fn().mockResolvedValue({
      url: "https://example.com",
      title: "Example",
      html: "<html><body><a href='https://result-1.com'>Result 1</a></body></html>",
      statusCode: 200,
      headers: {},
    } as BrowserPageContent),
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn().mockResolvedValue(undefined),
    listInputs: vi.fn().mockResolvedValue([]),
    listClickables: vi.fn().mockResolvedValue([]),
    screenshot: vi.fn().mockResolvedValue(""),
  }
}

function successEngine(id: string, resultsCount: number): { id: string; execute: () => Promise<EngineResult> } {
  return {
    id,
    execute: vi.fn().mockResolvedValue({
      success: true,
      pageContent: {
        url: `https://${id}.example.com`,
        title: "Results",
        html: "<html><body></body></html>",
        statusCode: 200,
        headers: {},
      },
      results: Array.from({ length: resultsCount }, (_, i) => ({
        url: `https://result-${id}-${i}.com`,
        title: `Result ${i}`,
        snippet: `Snippet ${i}`,
      })),
      durationMs: 100,
    } as EngineResult),
  }
}

function failingEngine(id: string, failureReason: EngineResult["failureReason"], antiBot = false): { id: string; execute: () => Promise<EngineResult> } {
  return {
    id,
    execute: vi.fn().mockResolvedValue({
      success: false,
      failureReason,
      errorMessage: antiBot ? "anti-bot detected" : "engine failed",
      pageContent: {
        url: `https://${id}.example.com`,
        title: antiBot ? "Captcha Challenge" : "Error",
        html: antiBot ? "<html><body>captcha</body></html>" : "<html><body>error</body></html>",
        statusCode: 200,
        headers: {},
      },
      results: [],
      durationMs: 100,
    } as EngineResult),
  }
}

describe("createBrowserRuntime", () => {
  it("审批未通过时直接失败并生成 approval_denied 回执", async () => {
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 3) as never,
      fallbackEngine: successEngine("patchright", 3) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask({ approvalStatus: "pending" }))
    expect(result.summary.status).toBe("failed")
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].failureReason).toBe("approval_denied")
    expect(result.events.some((e) => e.eventType === "tool.call.failed")).toBe(true)
  })

  it("static fast path 成功时直接返回，不启动浏览器引擎", async () => {
    const staticEngine = successEngine("static-fast-path", 2)
    const primaryEngine = successEngine("playwright-stealth", 3)
    const createSession = vi.fn().mockResolvedValue(makeMockSession())

    const runtime = createBrowserRuntime({
      staticEngine: staticEngine as never,
      primaryEngine: primaryEngine as never,
      fallbackEngine: successEngine("patchright", 3) as never,
      sessionManager: createSessionManager({ createSession }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask({ plan: { ...makeTask().plan, requiresBrowser: false } }))
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].outcome).toBe("success")
    expect(staticEngine.execute).toHaveBeenCalledTimes(1)
    expect(primaryEngine.execute).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
  })

  it("L1 失败时降级到 L2，L2 成功则返回 L2 结果", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = successEngine("patchright", 2)
    const session = makeMockSession()

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(session) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(2)
    expect(result.receipts[0].outcome).toBe("failure")
    expect(result.receipts[1].outcome).toBe("success")
    expect(result.events.some((e) => e.payload.stage === "patchright-fallback")).toBe(true)
    expect(session.close).toHaveBeenCalled()
  })

  it("L1 和 L2 均失败时进入人工接管，接管成功则返回成功", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = failingEngine("patchright", "parse_failed", true)

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({
        onHandoff: vi.fn().mockResolvedValue({
          handled: true,
          pageContent: {
            url: "https://manual.example.com",
            title: "Manual",
            html: "<html><body><a href='https://result.com'>Result</a></body></html>",
            statusCode: 200,
            headers: {},
          },
        }),
      }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(3)
    expect(result.receipts[2].outcome).toBe("success")
    expect(result.events.some((e) => e.payload.stage === "captcha-handoff")).toBe(true)
  })

  it("全部失败时返回 failed 摘要与 evidence pack", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = failingEngine("patchright", "parse_failed", true)

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("failed")
    expect(result.receipts).toHaveLength(3)
    expect(result.evidencePack.taskId).toBe("task-001")
    expect(result.evidencePack.sourceUrls.length).toBeGreaterThanOrEqual(0)
    expect(result.events.some((e) => e.eventType === "tool.call.failed")).toBe(true)
  })

  it("emitEvent 回调在每阶段被调用", async () => {
    const emitEvent = vi.fn()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      emitEvent,
    })

    await runtime.execute(makeTask())
    expect(emitEvent).toHaveBeenCalled()
    const types = emitEvent.mock.calls.map((c) => (c[0] as { eventType: string }).eventType)
    expect(types).toContain("tool.call.started")
    expect(types).toContain("tool.call.completed")
  })
})

describe("receipt writer", () => {
  it("生成包含必填字段的 SearchActionReceipt", () => {
    const writer = createReceiptWriter()
    const task = makeTask()
    const receipt = writer.writeReceipt({
      task,
      engineType: "general",
      outcome: "success",
      sourceUrls: ["https://example.com"],
      durationMs: 120,
    })

    expect(receipt.taskId).toBe(task.taskId)
    expect(receipt.workflowRunId).toBe(task.workflowRunId)
    expect(receipt.engineType).toBe("general")
    expect(receipt.outcome).toBe("success")
    expect(receipt.sourceUrls).toEqual(["https://example.com"])
    expect(receipt.durationMs).toBe(120)
    expect(receipt.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(receipt.receiptId).toMatch(/^rcpt-/)
  })
})

describe("evidence pack builder", () => {
  it("聚合多步回执并去重 sourceUrls", () => {
    const builder = createEvidencePackBuilder()
    const task = makeTask()
    const receipts = [
      {
        receiptId: "r1",
        taskId: task.taskId,
        workflowRunId: task.workflowRunId,
        engineType: "general" as const,
        outcome: "success" as const,
        executedAt: new Date().toISOString(),
        sourceUrls: ["https://a.com", "https://b.com"],
        durationMs: 100,
        version: "1.0.0",
      },
      {
        receiptId: "r2",
        taskId: task.taskId,
        workflowRunId: task.workflowRunId,
        engineType: "general" as const,
        outcome: "failure" as const,
        executedAt: new Date().toISOString(),
        sourceUrls: ["https://b.com", "https://c.com"],
        failureReason: "parse_failed" as const,
        durationMs: 100,
        version: "1.0.0",
      },
    ] satisfies SearchActionReceipt[]

    const pack = builder.buildPack({ task, receipts, resultSnippets: [] })
    expect(pack.taskId).toBe(task.taskId)
    expect(pack.sourceUrls).toEqual(["https://a.com", "https://b.com", "https://c.com"])
    expect(pack.evidencePackId).toMatch(/^evp-/)
  })
})

describe("proxy router", () => {
  it("按轮询策略选择代理", () => {
    const router = createProxyRouter({ proxies: ["http://p1", "http://p2"] })
    const task = makeTask()
    expect(router.selectProxy(task)).toBe("http://p1")
    expect(router.selectProxy(task)).toBe("http://p2")
    expect(router.selectProxy(task)).toBe("http://p1")
  })

  it("无代理池时返回 undefined", () => {
    const router = createProxyRouter()
    expect(router.selectProxy(makeTask())).toBeUndefined()
  })
})

describe("P1 #5 — BrowserRuntime 注入 ProxyRouter 到 BrowserSession", () => {
  it("proxyRouter 提供代理 URL 时，session.proxyUrl 被赋值", async () => {
    const session = makeMockSession()
    const createSession = vi.fn().mockResolvedValue(session)

    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      proxyRouter: createProxyRouter({ proxies: ["http://proxy-1.example.com:8080"] }),
    })

    await runtime.execute(makeTask())
    expect((session as { proxyUrl?: string }).proxyUrl).toBe("http://proxy-1.example.com:8080")
  })

  it("proxyRouter 未提供时 session.proxyUrl 保持 undefined", async () => {
    const session = makeMockSession()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(session) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      // proxyRouter 省略
    })

    await runtime.execute(makeTask())
    expect((session as { proxyUrl?: string }).proxyUrl).toBeUndefined()
  })

  it("代理 URL 含凭据时，proxy-router-selected 事件 payload 脱敏", async () => {
    const emitEvent = vi.fn()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      proxyRouter: createProxyRouter({ proxies: ["http://user:secret@1.2.3.4:1080"] }),
      emitEvent,
    })

    await runtime.execute(makeTask())
    const selected = emitEvent.mock.calls
      .map((c) => c[0] as { payload: { stage?: string; proxyUrl?: string } })
      .find((e) => e.payload?.stage === "proxy-router-selected")
    expect(selected).toBeDefined()
    expect(selected!.payload.proxyUrl).not.toContain("secret")
    expect(selected!.payload.proxyUrl).toContain("***")
    expect(selected!.payload.proxyUrl).toContain("1.2.3.4:1080")
  })
})
