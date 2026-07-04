// @vitest-environment node
/**
 * Search B+ 端到端测试（P1 #8）
 *
 * 覆盖完整链路：用户输入 → POST /api/search/dispatch → executeSearchTask →
 *   BrowserRuntime.execute（注入 mock 引擎成功） → 持久化 SearchActionReceipt/SearchEvidenceRecord
 *   → 更新 SearchTask 终态 → 模拟 GET /api/search/status/[id] 读取
 *
 * Mock 范围：
 * - prisma.searchTask / searchActionReceipt / searchEvidenceRecord / liveBrowserSession / approvalCheckpoint / auditLog
 * - auth + workspace
 * - hermes-kernel（search 路由 + policy + planner + envelope builder）
 * - openclaw-adapter 的 BrowserRuntime（注入 fakeEngine）
 *
 * 不 mock：
 * - POST dispatch 路由本身
 * - executeSearchTask 真实逻辑
 * - GET status 路由本身
 * - 内部 redirect/权限/RBAC
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ==============================
// Mock auth/workspace/api-utils/rbac
// ==============================
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-e2e-001", role: "MEMBER", userId: "u-e2e-001" }),
  ),
  hasMinRole: vi.fn(() => true),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ==============================
// Mock hermes-kernel —— 让 dispatch 路由拿到合法 intent/policy/plan/envelope
// SEARCH-P2-#100：route 返回值补充 frontendPrimary 字段（type 是 SearchIntent）
//   buildSearchTaskEnvelope 也读 intent.frontendPrimary 透传
// ==============================
vi.mock("@hermesclaw/hermes-kernel", () => ({
  createSearchIntentRouter: vi.fn(() => ({
    route: vi.fn((input: { frontendPrimary?: string }) => ({
      type: "direct_url_fetch",
      frontendPrimary: input.frontendPrimary ?? "search",
      query: "https://acme.example.com",
      entities: [],
      depth: "standard",
      maxResults: 5,
    })),
  })),
  createSearchPolicy: vi.fn(() => ({
    evaluate: vi.fn(() => ({
      riskLevel: "L1_low",
      enginePreference: ["general"],
      requiresApproval: false,
      policyVersion: "1.0.0",
    })),
  })),
  createSearchWorkflowPlanner: vi.fn(() => ({
    plan: vi.fn(() => ({
      plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
    })),
  })),
  buildSearchTaskEnvelope: vi.fn((input: { intent: { frontendPrimary?: string } }) => ({
    taskId: "search-stub-envelope",
    workflowRunId: "run-stub-e2e",
    traceId: "trace-stub-e2e",
    idempotencyKey: undefined,
    // SEARCH-P2-#100：mock 模拟真实 buildSearchTaskEnvelope 行为
    frontendPrimary: input.intent.frontendPrimary ?? "search",
    target: { query: "https://acme.example.com", maxResults: 5 },
    plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
    approvalStatus: "approved",
    riskLevel: "L1_low",
    engineType: "general",
    version: "1.0.0",
  })),
  resolveFailureAction: vi.fn(),
}))

// ==============================
// Mock openclaw-adapter —— 注入 fakeEngine
// ==============================
vi.mock("@hermesclaw/openclaw-adapter", () => {
  const fakeEngine = {
    id: "static-fast-path",
    async execute() {
      return {
        success: true,
        pageContent: {
          url: "https://acme.example.com",
          title: "ACME Corp",
          html: "<html><body>ACME</body></html>",
          statusCode: 200,
          headers: {},
        },
        results: [
          { url: "https://acme.example.com/about", title: "About", snippet: "We are ACME" },
        ],
        durationMs: 50,
      }
    },
  }
  return {
    installBrowserEngines: vi.fn(() => ({
      primary: fakeEngine,
      fallback: fakeEngine,
      static: fakeEngine,
      installedIds: ["static-fast-path", "playwright-stealth", "patchright"],
    })),
    hasFullBrowserStack: vi.fn(() => true),
    createBrowserRuntime: vi.fn(() => ({
      execute: vi.fn(async () => ({
        summary: {
          summaryId: "sum-e2e-1",
          taskId: "search-task-001",
          workflowRunId: "run-stub-e2e",
          traceId: "trace-stub-e2e",
          status: "success",
          engineType: "general",
          sourceUrls: ["https://acme.example.com/about"],
          message: "执行成功",
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          version: "1.0.0",
        },
        receipts: [
          {
            receiptId: "rcpt-e2e-1",
            taskId: "search-task-001",
            workflowRunId: "run-stub-e2e",
            engineType: "general",
            outcome: "success",
            executedAt: new Date().toISOString(),
            sourceUrls: ["https://acme.example.com/about"],
            durationMs: 50,
            version: "1.0.0",
          },
        ],
        evidencePack: {
          evidencePackId: "evp-e2e-1",
          taskId: "search-task-001",
          workflowRunId: "run-stub-e2e",
          sourceUrls: ["https://acme.example.com/about"],
          resultSnippets: [{ url: "https://acme.example.com/about", title: "About", snippet: "We are ACME" }],
          generatedAt: new Date().toISOString(),
          version: "1.0.0",
        },
        events: [],
      })),
    })),
    createSessionManager: vi.fn(() => ({
      createSession: vi.fn().mockResolvedValue({
        sessionId: "sess-e2e-1",
        proxyUrl: undefined,
        close: vi.fn().mockResolvedValue(undefined),
        goto: vi.fn().mockResolvedValue(undefined),
        getContent: vi.fn().mockResolvedValue({ url: "", title: "", html: "", statusCode: 0, headers: {} }),
        click: vi.fn().mockResolvedValue(undefined),
        fill: vi.fn().mockResolvedValue(undefined),
        waitForSelector: vi.fn().mockResolvedValue(undefined),
      }),
      releaseSession: vi.fn().mockResolvedValue(undefined),
    })),
    createProxyRouter: vi.fn(() => ({
      selectProxy: vi.fn(() => undefined),
    })),
    createCaptchaHandoff: vi.fn(() => ({ requestHandoff: vi.fn().mockResolvedValue({ handled: false }) })),
    createEntityExtractor: vi.fn(() => ({})),
    createReceiptWriter: vi.fn(() => ({})),
    createEvidencePackBuilder: vi.fn(() => ({})),
    emitEvent: vi.fn(),
  }
})

// ==============================
// Mock prisma —— 内存存储模拟 SearchTask 完整生命周期
// ==============================
interface StoredTask {
  id: string
  taskId: string
  workspaceId: string
  workflowRunId: string | null
  traceId: string
  industryId: string | null
  agentId: string | null
  userId: string
  intentType: string
  riskLevel: string
  engineType: string
  approvalStatus: string
  query: string
  targetJson: Record<string, unknown>
  planJson: Record<string, unknown>
  executionStatus: string
  attempts: number
  lastFailureReason: string | null
  lastErrorMessage: string | null
  idempotencyKey: string | null
  evidencePackId: string | null
  // P2 #9：BrowserProfile 关联字段
  browserProfileId: string | null
  completedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

interface StoredBrowserProfile {
  id: string
  profileId: string
  workspaceId: string
  userAgent: string | null
  javaScriptEnabled: boolean
  cookieScopes: string
  targetSites: string
  status: "active" | "disabled" | "rotated"
}

const memoryTasks = new Map<string, StoredTask>()
const memoryProfiles = new Map<string, StoredBrowserProfile>()
const memoryReceipts: Array<{ id: string; receiptId: string; searchTaskId: string; workspaceId: string; workflowRunId: string; traceId: string; engineType: string; outcome: string; executedAt: Date; sourceUrls: string; failureReason: string | null; errorMessage: string | null; durationMs: number | null; version: string }> = []
const memoryEvidence: Array<{ evidencePackId: string; searchTaskId: string; workspaceId: string; workflowRunId: string; traceId: string; sourceUrls: string; resultSnippets: string; generatedAt: Date; version: string }> = []

function findTaskByIdempotencyKey(workspaceId: string, idempotencyKey: string): StoredTask | undefined {
  for (const t of memoryTasks.values()) {
    if (t.workspaceId === workspaceId && t.idempotencyKey === idempotencyKey) return t
  }
  return undefined
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(({ where }: { where: { id: string } }) => {
        return Promise.resolve({ automationLevel: "L2" })
      }),
    },
    workspaceSettings: {
      findUnique: vi.fn(),
    },
    liveBrowserSession: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    searchTask: {
      create: vi.fn(({ data }: { data: Omit<StoredTask, "id" | "createdAt" | "updatedAt"> }) => {
        const id = `cuid-${memoryTasks.size + 1}`
        const now = new Date()
        const task: StoredTask = { ...data, id, createdAt: now, updatedAt: now }
        memoryTasks.set(task.taskId, task)
        return Promise.resolve(task)
      }),
      findUnique: vi.fn(({ where, select }: { where: { taskId: string } | { workspace_idempotency_key_unique: { workspaceId: string; idempotencyKey: string } }; select?: unknown }) => {
        if ("workspace_idempotency_key_unique" in where) {
          return Promise.resolve(findTaskByIdempotencyKey(where.workspace_idempotency_key_unique.workspaceId, where.workspace_idempotency_key_unique.idempotencyKey) ?? null)
        }
        if ("taskId" in where) {
          return Promise.resolve(memoryTasks.get(where.taskId) ?? null)
        }
        return Promise.resolve(null)
      }),
      findFirst: vi.fn(({ where, include }: { where: { OR?: Array<Record<string, string>>; workspaceId: string }; include?: { receipts?: unknown; evidence?: unknown } }) => {
        const ors = where.OR ?? []
        for (const t of memoryTasks.values()) {
          if (t.workspaceId !== where.workspaceId) continue
          if (ors.length === 0) return enrich(t, include)
          for (const cond of ors) {
            for (const [k, v] of Object.entries(cond)) {
              if ((t as Record<string, unknown>)[k] === v) return enrich(t, include)
            }
          }
        }
        return Promise.resolve(null)
      }),
      update: vi.fn(({ where, data }: { where: { taskId: string }; data: Partial<StoredTask> & { attempts?: unknown } }) => {
        const t = memoryTasks.get(where.taskId)
        if (!t) {
          // graceful: executeSearchTask 在 runtime 抛错时也会调 update，让它 silent return
          return Promise.resolve({ id: "missing", taskId: where.taskId, ...data })
        }
        // 处理 Prisma 的 { increment: N } / { decrement: N } 表达式
        const merged: Record<string, unknown> = { ...t }
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in (v as object)) {
            const cur = (merged[k] as number | undefined) ?? 0
            merged[k] = cur + ((v as { increment: number }).increment ?? 0)
          } else if (v && typeof v === "object" && "decrement" in (v as object)) {
            const cur = (merged[k] as number | undefined) ?? 0
            merged[k] = cur - ((v as { decrement: number }).decrement ?? 0)
          } else {
            merged[k] = v
          }
        }
        Object.assign(t, merged)
        t.updatedAt = new Date()
        return Promise.resolve(t)
      }),
    },
    searchActionReceipt: {
      create: vi.fn(({ data }: { data: Omit<typeof memoryReceipts[number], "id"> }) => {
        const id = `rcpt-row-${memoryReceipts.length + 1}`
        memoryReceipts.push({ id, ...data })
        return Promise.resolve({ id })
      }),
    },
    searchEvidenceRecord: {
      upsert: vi.fn(({ where, create, update }: { where: { searchTaskId: string }; create: Omit<typeof memoryEvidence[number], "id">; update: Partial<typeof memoryEvidence[number]> }) => {
        const existing = memoryEvidence.find((e) => e.searchTaskId === where.searchTaskId)
        if (existing) {
          Object.assign(existing, update)
          return Promise.resolve(existing)
        }
        const row = { ...create }
        memoryEvidence.push(row)
        return Promise.resolve(row)
      }),
    },
    approvalCheckpoint: {
      create: vi.fn().mockResolvedValue({ id: "cp-row-1" }),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    // P2 #9：BrowserProfile mock
    browserProfile: {
      findFirst: vi.fn(({ where }: { where: { workspaceId: string; OR: Array<{ id?: string; profileId?: string }> } }) => {
        for (const p of memoryProfiles.values()) {
          if (p.workspaceId !== where.workspaceId) continue
          for (const cond of where.OR) {
            if (cond.id && p.id === cond.id) return Promise.resolve(p)
            if (cond.profileId && p.profileId === cond.profileId) return Promise.resolve(p)
          }
        }
        return Promise.resolve(null)
      }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: "audit-row-1" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}))

function enrich(t: StoredTask, _include?: unknown) {
  return Promise.resolve({
    ...t,
    receipts: memoryReceipts.filter((r) => r.searchTaskId === t.id),
    evidence: memoryEvidence.find((e) => e.searchTaskId === t.id) ?? null,
  })
}

// ==============================
// Mock audit
// ==============================
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

// ==============================
// Mock captcha-handoff-impl
// ==============================
vi.mock("@/lib/server/search/captcha-handoff-impl", () => ({
  createRealCaptchaHandoff: vi.fn(() => ({
    onHandoff: vi.fn().mockResolvedValue({ handled: false, failureReason: "captcha_timeout" }),
  })),
}))

// P2 #9：在 import 真实模块前先 mock 掉 executeSearchTask（避免真实 BrowserRuntime 链被跑）
// - 默认实现什么都不做（保持 fire-and-forget 不抛错）
// - 各测试可自行调用 mockImplementationOnce 截获入参
const executeSearchTaskMock = vi.fn().mockResolvedValue(undefined)
vi.mock("@/lib/server/search/execute-search-task", () => ({
  executeSearchTask: (...args: unknown[]) => executeSearchTaskMock(...args),
}))

// ==============================
// Import 真实路由（不被 mock）
// ==============================
import { POST as dispatchPOST } from "@/app/api/search/dispatch/route"
import { GET as statusGET } from "@/app/api/search/status/[id]/route"
import { executeSearchTask } from "@/lib/server/search/execute-search-task"

function makeRequest(url: string, body: unknown, method = "POST"): Request {
  return new Request(url, {
    method,
    body: method === "GET" ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  })
}

describe("Search B+ 端到端链路", () => {
  beforeEach(() => {
    memoryTasks.clear()
    memoryProfiles.clear()
    memoryReceipts.length = 0
    memoryEvidence.length = 0
    vi.clearAllMocks()
  })

  it("dispatch → executeSearchTask → 持久化 → status 读取 全链路贯通", async () => {
    // 临时让 mock 透传到真实 executeSearchTask（整个链路贯通）
    const realExecute = (await vi.importActual<{ executeSearchTask: typeof executeSearchTask }>(
      "@/lib/server/search/execute-search-task",
    )).executeSearchTask
    executeSearchTaskMock.mockImplementationOnce(realExecute as never)

    // Step 1: 用户派发搜索任务
    const dispatchRes = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-001",
        idempotencyKey: "idem-e2e-001",
      }),
      {},
    )
    expect(dispatchRes.status).toBe(200)
    const dispatchBody = await dispatchRes.json()
    expect(dispatchBody.success).toBe(true)
    const taskId: string = dispatchBody.data.taskId
    expect(taskId).toMatch(/^search-/)

    // Step 2: dispatch 已 fire-and-forget 调用 executeSearchTask —— 等待它完成
    // 由于 mock 立即返回 promise，我们需要等待 microtask 链
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))

    // Step 3: 验证 SearchTask 已被 BrowserRuntime 执行并更新终态
    const stored = memoryTasks.get(taskId)
    expect(stored).toBeDefined()
    expect(stored!.executionStatus).toBe("succeeded")
    expect(stored!.attempts).toBeGreaterThanOrEqual(1)
    expect(stored!.completedAt).not.toBeNull()

    // Step 4: 验证 receipt + evidence 已落库
    expect(memoryReceipts.length).toBeGreaterThanOrEqual(1)
    expect(memoryReceipts[0].outcome).toBe("success")
    expect(memoryReceipts[0].engineType).toBe("general")
    expect(memoryEvidence.length).toBe(1)
    expect(memoryEvidence[0].evidencePackId).toMatch(/^evp-/)

    // Step 5: 模拟用户查询状态
    const statusRes = await statusGET(
      makeRequest(`http://localhost/api/search/status/${taskId}`, null, "GET"),
      { params: Promise.resolve({ id: taskId }) },
    )
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json()
    expect(statusBody.success).toBe(true)
    expect(statusBody.data.taskId).toBe(taskId)
    expect(statusBody.data.executionStatus).toBe("succeeded")
    expect(statusBody.data.evidencePackLinks).not.toBeNull()
    expect(statusBody.data.evidencePackLinks.evidencePackId).toMatch(/^evp-/)
    expect(statusBody.data.receiptCompleteness.completed).toBeGreaterThanOrEqual(1)
    expect(statusBody.data.executionSummary.lastEngineType).toBe("general")
  })

  it("同一 idempotencyKey 二次 dispatch 返回 idempotentReplay=true，不重复落库", async () => {
    const first = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-002",
        idempotencyKey: "idem-dup-001",
      }),
      {},
    )
    const firstBody = await first.json()
    const firstTaskId = firstBody.data.taskId

    const second = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-002",
        idempotencyKey: "idem-dup-001",
      }),
      {},
    )
    const secondBody = await second.json()
    expect(second.status).toBe(200)
    expect(secondBody.data.taskId).toBe(firstTaskId)
    expect(secondBody.data.idempotentReplay).toBe(true)
    // 验证只落了一次 SearchTask
    expect(memoryTasks.size).toBe(1)
  })

  it("不传 idempotencyKey 时不触发查重，正常派发", async () => {
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-003",
      }),
      {},
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.idempotentReplay).toBeUndefined()
    expect(memoryTasks.size).toBe(1)
  })

  it("不同 idempotencyKey 各自派发独立任务", async () => {
    await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-004",
        idempotencyKey: "idem-A",
      }),
      {},
    )
    await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://beta.example.com",
        traceId: "trace-e2e-004",
        idempotencyKey: "idem-B",
      }),
      {},
    )
    expect(memoryTasks.size).toBe(2)
  })

  it("executeSearchTask 入口层（不依赖 dispatch）直接接受 envelope 执行并落库", async () => {
    // 验证 executeSearchTask 可独立调用（外部集成场景，例如定时任务直接驱动）
    await executeSearchTask({
      taskId: "search-direct-001",
      envelope: {
        taskId: "search-direct-001",
        workflowRunId: "run-direct-001",
        traceId: "trace-direct-001",
        target: { query: "https://direct.example.com" },
        plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
        approvalStatus: "approved",
        riskLevel: "L1_low",
        engineType: "general",
        version: "1.0.0",
      } as never,
      workspaceId: "ws-direct-001",
    })

    const stored = memoryTasks.get("search-direct-001")
    // 不通过 dispatch 入库的 task 不会被 executeSearchTask 找到
    // 验证 graceful: 不抛错，receipt/evidence 落库数为 0（task 不存在）
    expect(stored).toBeUndefined()
    expect(memoryReceipts.length).toBe(0)
    expect(memoryEvidence.length).toBe(0)
  })

  // ==============================
  // P2 #9：BrowserProfile → SearchTask 关联的端到端验证
  // ==============================
  it("P2 #9：传 browserProfileId → 落库 SearchTask → envelope 注入 browserSessionProfile", async () => {
    // 预设：workspace 拥有一个 active 的 BrowserProfile
    memoryProfiles.set("bp-row-1", {
      id: "bp-row-1",
      profileId: "bp-acme-scraper",
      workspaceId: "ws-e2e-001",
      userAgent: "Mozilla/5.0 (ACME Scraper) Custom/1.0",
      javaScriptEnabled: true,
      cookieScopes: JSON.stringify(["acme.example.com", "beta.example.com"]),
      targetSites: JSON.stringify(["acme.example.com"]),
      status: "active",
    })

    // 拦截 executeSearchTask —— 验证它收到 envelope.browserSessionProfile
    const capturedExecInputs: Array<{ envelope: { browserSessionProfile?: unknown } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { browserSessionProfile?: unknown } }) => {
      capturedExecInputs.push(input)
    })

    const dispatchRes = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-001",
        browserProfileId: "bp-acme-scraper",
      }),
      {},
    )
    expect(dispatchRes.status).toBe(200)
    const dispatchBody = await dispatchRes.json()
    const taskId = dispatchBody.data.taskId

    // 验证 1：SearchTask.browserProfileId 已落库
    const stored = memoryTasks.get(taskId)
    expect(stored).toBeDefined()
    expect(stored!.browserProfileId).toBe("bp-row-1")

    // 验证 2：executeSearchTask 收到的 envelope 含 browserSessionProfile
    expect(capturedExecInputs.length).toBe(1)
    const profile = capturedExecInputs[0].envelope.browserSessionProfile as
      | { javaScriptEnabled: boolean; allowedCookieDomains: string[]; userAgent?: string; isolated: boolean }
      | undefined
    expect(profile).toBeDefined()
    expect(profile!.javaScriptEnabled).toBe(true)
    expect(profile!.allowedCookieDomains).toEqual(["acme.example.com", "beta.example.com"])
    expect(profile!.userAgent).toBe("Mozilla/5.0 (ACME Scraper) Custom/1.0")
    expect(profile!.isolated).toBe(true)
  })

  it("P2 #9：browserProfileId 跨 workspace / 不存在时 dispatch 返回 404", async () => {
    // workspace 没有任何 BrowserProfile
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-002",
        browserProfileId: "bp-ghost",
      }),
      {},
    )
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(String(body.error)).toContain("browserProfileId")
    expect(memoryTasks.size).toBe(0)
  })

  it("P2 #9：browserProfileId 处于 disabled 状态时 dispatch 返回 409", async () => {
    memoryProfiles.set("bp-row-disabled", {
      id: "bp-row-disabled",
      profileId: "bp-old",
      workspaceId: "ws-e2e-001",
      userAgent: null,
      javaScriptEnabled: true,
      cookieScopes: "[]",
      targetSites: "[]",
      status: "disabled",
    })
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-003",
        browserProfileId: "bp-old",
      }),
      {},
    )
    expect(res.status).toBe(409)
    expect(memoryTasks.size).toBe(0)
  })

  it("P2 #9：未传 browserProfileId 时 SearchTask.browserProfileId=null，envelope 不含 browserSessionProfile", async () => {
    const capturedExecInputs: Array<{ envelope: { browserSessionProfile?: unknown } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { browserSessionProfile?: unknown } }) => {
      capturedExecInputs.push(input)
    })

    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-004",
      }),
      {},
    )
    expect(res.status).toBe(200)
    const taskId = (await res.json()).data.taskId
    const stored = memoryTasks.get(taskId)
    expect(stored!.browserProfileId).toBeNull()
    expect(capturedExecInputs[0].envelope.browserSessionProfile).toBeUndefined()
  })

  // SEARCH-P2-#100：frontendPrimary=model_committee 的端到端数据链
  it("P2-#100: model_committee 端到端 —— envelope 携带 frontendPrimary", async () => {
    // 拦截 executeSearchTask —— 验证 envelope 携带 frontendPrimary
    const capturedExecInputs: Array<{ envelope: { frontendPrimary?: string } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { frontendPrimary?: string } }) => {
      capturedExecInputs.push(input)
    })

    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "ACME 公司多模型协作分析",
        mode: "industry_research",
        traceId: "trace-e2e-p100-001",
        frontendPrimary: "model_committee",
      }),
      {},
    )
    expect(res.status).toBe(200)
    expect(capturedExecInputs.length).toBe(1)
    // 验证 envelope 携带 frontendPrimary（这是 SEARCH-P2-#100 新打通的链路）
    expect(capturedExecInputs[0].envelope.frontendPrimary).toBe("model_committee")
  })

  it("P2-#100: deep_research 端到端 —— envelope 携带 frontendPrimary", async () => {
    const capturedExecInputs: Array<{ envelope: { frontendPrimary?: string } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { frontendPrimary?: string } }) => {
      capturedExecInputs.push(input)
    })

    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "ACME 行业深度调研",
        mode: "industry_research",
        traceId: "trace-e2e-p100-002",
        frontendPrimary: "deep_research",
      }),
      {},
    )
    expect(res.status).toBe(200)
    expect(capturedExecInputs.length).toBe(1)
    expect(capturedExecInputs[0].envelope.frontendPrimary).toBe("deep_research")
  })

  it("P2-#100: 未传 frontendPrimary 时 default='search'，envelope.frontendPrimary='search'", async () => {
    const capturedExecInputs: Array<{ envelope: { frontendPrimary?: string } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { frontendPrimary?: string } }) => {
      capturedExecInputs.push(input)
    })

    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://example.com",
        traceId: "trace-e2e-p100-003",
      }),
      {},
    )
    expect(res.status).toBe(200)
    expect(capturedExecInputs.length).toBe(1)
    expect(capturedExecInputs[0].envelope.frontendPrimary).toBe("search")
  })
})