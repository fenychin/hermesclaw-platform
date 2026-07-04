// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

// mock auth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// mock workspace context —— MEMBER 满足 withRBAC
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({
      workspaceId: "ws-test-123",
      role: "MEMBER",
      userId: "u-test-123",
    })
  ),
  hasMinRole: vi.fn(() => true),
}))

// mock hermes-kernel —— 仅桩出 POST 用到的入口
vi.mock("@hermesclaw/hermes-kernel", () => ({
  createSearchIntentRouter: vi.fn(() => ({
    route: vi.fn(() => ({
      type: "direct_url_fetch",
      query: "https://example.com",
      entities: [],
      depth: "standard",
      maxResults: 10,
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
      plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: false },
    })),
  })),
  buildSearchTaskEnvelope: vi.fn(() => ({
    taskId: "search-stub",
    workflowRunId: "run-stub",
    traceId: "trace-stub",
    target: { query: "https://example.com", maxResults: 10 },
    plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: false },
    approvalStatus: "approved",
    riskLevel: "L1_low",
    engineType: "general",
    version: "1.0.0",
  })),
  resolveFailureAction: vi.fn(),
}))

// mock prisma —— 只提供 POST 路径上需要的最小调用面
const mockSearchTaskCreate = vi.fn()
const mockWorkspaceFindUnique = vi.fn()
const mockWorkspaceSettingsFindUnique = vi.fn()
const mockApprovalCheckpointCreate = vi.fn()
const mockBrowserProfileFindFirst = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: {
      create: (...args: unknown[]) => mockSearchTaskCreate(...args),
      // P1 #6：幂等查重
      findUnique: vi.fn().mockResolvedValue(null),
    },
    workspace: {
      // P1 #4：dispatch 读 Workspace.automationLevel（不再是 WorkspaceSettings.defaultModel）
      findUnique: (...args: unknown[]) => mockWorkspaceFindUnique(...args),
    },
    workspaceSettings: {
      findUnique: (...args: unknown[]) => mockWorkspaceSettingsFindUnique(...args),
    },
    approvalCheckpoint: {
      create: (...args: unknown[]) => mockApprovalCheckpointCreate(...args),
    },
    browserProfile: {
      // P2 #9：dispatch 校验 BrowserProfile 存在性 + 状态
      findFirst: (...args: unknown[]) => mockBrowserProfileFindFirst(...args),
    },
  },
}))

// mock audit —— 静默化
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

// mock executeSearchTask —— P0-#2 修复点：dispatch 派发成功后异步触发 BrowserRuntime
// 单测只验证 dispatch 路由本身，不验证 BrowserRuntime 执行链（execute-search-task.test.ts 单独覆盖）
const mockExecuteSearchTask = vi.fn().mockResolvedValue(undefined)
vi.mock("@/lib/server/search/execute-search-task", () => ({
  executeSearchTask: (...args: unknown[]) => mockExecuteSearchTask(...args),
}))

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/search/dispatch", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

describe("POST /api/search/dispatch — traceId 必填校验", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchTaskCreate.mockResolvedValue({
      taskId: "search-stub",
      workflowRunId: "run-stub",
    })
    mockWorkspaceFindUnique.mockResolvedValue({
      automationLevel: "L2",
    })
  })

  it("缺少 traceId 时返回 400，错误信息明确指向 traceId", async () => {
    const req = makeRequest({ query: "https://example.com" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(String(body.error)).toContain("traceId")

    // 不应走到 hermes-kernel，也不应写库
    expect(mockSearchTaskCreate).not.toHaveBeenCalled()
    expect(mockApprovalCheckpointCreate).not.toHaveBeenCalled()
  })

  it("traceId 为空字符串时返回 400（min(1) 校验）", async () => {
    const req = makeRequest({ query: "https://example.com", traceId: "" })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(String(body.error)).toContain("traceId")
    expect(mockSearchTaskCreate).not.toHaveBeenCalled()
  })

  it("提供合法 traceId 时正常派发，且 traceId 透传到 SearchTask", async () => {
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-abc-123",
    })
    const res = await POST(req, {})
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.traceId).toBe("trace-abc-123")

    // 验证 traceId 真实写入 prisma.searchTask.create 的 data
    expect(mockSearchTaskCreate).toHaveBeenCalledTimes(1)
    const createArgs = mockSearchTaskCreate.mock.calls[0][0] as { data: { traceId: string } }
    expect(createArgs.data.traceId).toBe("trace-abc-123")
  })

  it("派发成功后触发 executeSearchTask 异步执行（P0-#2 修复）", async () => {
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-abc-456",
    })
    await POST(req, {})

    expect(mockExecuteSearchTask).toHaveBeenCalledTimes(1)
    const args = mockExecuteSearchTask.mock.calls[0][0] as {
      taskId: string
      envelope: { taskId: string; approvalStatus: string }
      workspaceId: string
    }
    expect(args.taskId).toMatch(/^search-/)
    expect(args.envelope.taskId).toBe(args.taskId)
    expect(args.workspaceId).toBe("ws-test-123")
  })

  it("executeSearchTask 抛错时不阻断 200 响应", async () => {
    mockExecuteSearchTask.mockRejectedValueOnce(new Error("runtime crash"))
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-abc-789",
    })
    const res = await POST(req, {})
    // dispatch 路由已成功落 SearchTask + 写审计，executeSearchTask 是 fire-and-forget
    expect(res.status).toBe(200)
  })

  // P1 #4 修复断言
  it("读 Workspace.automationLevel（而非 WorkspaceSettings.defaultModel）", async () => {
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L3" })
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-abc-p14",
    })
    await POST(req, {})
    expect(mockWorkspaceFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ws-test-123" },
        select: { automationLevel: true },
      }),
    )
    // WorkspaceSettings 不再被查询
    expect(mockWorkspaceSettingsFindUnique).not.toHaveBeenCalled()
  })

  it("Workspace.automationLevel 缺失时退化为 L2（兜底）", async () => {
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: null })
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-abc-p14b",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)
  })

  // P1 #6 幂等性
  it("同一 idempotencyKey 二次派发返回 idempotentReplay=true", async () => {
    // 第一次派发
    await POST(
      makeRequest({
        query: "https://example.com",
        traceId: "trace-p16-001",
        idempotencyKey: "idem-test-001",
      }),
      {},
    )
    // 第二次同 idempotencyKey：dispatch 应通过 findUnique 查重后直接返回已有 taskId
    // 让 findUnique 返回刚才落库的 task
    const createdTask = mockSearchTaskCreate.mock.results[0]?.value
    if (createdTask) {
      const prisma = await import("@/lib/prisma")
      ;(prisma.prisma.searchTask.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        taskId: createdTask.taskId,
        workflowRunId: createdTask.workflowRunId,
        traceId: createdTask.traceId,
        executionStatus: "dispatched",
        approvalStatus: "approved",
      })
    }

    const res = await POST(
      makeRequest({
        query: "https://example.com",
        traceId: "trace-p16-002",
        idempotencyKey: "idem-test-001",
      }),
      {},
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.idempotentReplay).toBe(true)
  })

  // P2 #9 修复断言
  it("browserProfileId 落库到 SearchTask 并注入 envelope.browserSessionProfile", async () => {
    mockBrowserProfileFindFirst.mockResolvedValue({
      id: "bp-cuid-1",
      profileId: "bp-abc",
      userAgent: "Mozilla/5.0 Custom",
      javaScriptEnabled: true,
      cookieScopes: '["acme.com","beta.com"]',
      targetSites: '["acme.com"]',
      status: "active",
    })
    mockSearchTaskCreate.mockResolvedValueOnce({
      taskId: "search-p29-001",
      workflowRunId: null,
      traceId: "trace-p29-001",
    })
    const req = makeRequest({
      query: "https://acme.example.com",
      traceId: "trace-p29-001",
      browserProfileId: "bp-abc",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)

    // 验证 SearchTask.browserProfileId 落库
    expect(mockBrowserProfileFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-test-123",
          OR: expect.any(Array),
        }),
      }),
    )
    const createArgs = mockSearchTaskCreate.mock.calls.at(-1)?.[0] as { data: { browserProfileId: string | null } }
    expect(createArgs.data.browserProfileId).toBe("bp-cuid-1")

    // 验证 executeSearchTask 收到 envelope.browserSessionProfile
    const execArgs = mockExecuteSearchTask.mock.calls.at(-1)?.[0] as {
      envelope: { browserSessionProfile?: { javaScriptEnabled: boolean; allowedCookieDomains: string[]; userAgent?: string } }
    }
    expect(execArgs.envelope.browserSessionProfile).toBeDefined()
    expect(execArgs.envelope.browserSessionProfile!.javaScriptEnabled).toBe(true)
    expect(execArgs.envelope.browserSessionProfile!.allowedCookieDomains).toEqual(["acme.com", "beta.com"])
    expect(execArgs.envelope.browserSessionProfile!.userAgent).toBe("Mozilla/5.0 Custom")
  })

  it("browserProfileId 不存在或跨 workspace 时返回 404", async () => {
    mockBrowserProfileFindFirst.mockResolvedValue(null)
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-p29-002",
      browserProfileId: "bp-nonexistent",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(404)
    expect(mockSearchTaskCreate).not.toHaveBeenCalled()
  })

  it("browserProfileId 处于 disabled/rotated 状态时返回 409", async () => {
    mockBrowserProfileFindFirst.mockResolvedValue({
      id: "bp-cuid-2",
      profileId: "bp-disabled",
      userAgent: null,
      javaScriptEnabled: true,
      cookieScopes: "[]",
      targetSites: "[]",
      status: "disabled",
    })
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-p29-003",
      browserProfileId: "bp-disabled",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(409)
  })

  it("未传 browserProfileId 时不查 profile、不注入 browserSessionProfile", async () => {
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-p29-004",
    })
    await POST(req, {})
    expect(mockBrowserProfileFindFirst).not.toHaveBeenCalled()
    const execArgs = mockExecuteSearchTask.mock.calls.at(-1)?.[0] as {
      envelope: { browserSessionProfile?: unknown }
    }
    expect(execArgs.envelope.browserSessionProfile).toBeUndefined()
  })
})

// SEARCH-P2-#100：frontendPrimary 透传到 dispatchSearchCore 的契约
describe("POST /api/search/dispatch —— frontendPrimary 透传（SEARCH-P2-#100）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L2" })
    mockSearchTaskCreate.mockResolvedValue({
      taskId: "search-p100-001",
      workflowRunId: null,
      traceId: "trace-p100-001",
    })
  })

  it("传 frontendPrimary='model_committee' 时路由正常派发（premium 强制审批）", async () => {
    const req = makeRequest({
      query: "ACME 公司",
      traceId: "trace-p100-001",
      frontendPrimary: "model_committee",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)
  })

  it("传 frontendPrimary='deep_research' 时路由正常派发", async () => {
    const req = makeRequest({
      query: "ACME 公司",
      traceId: "trace-p100-002",
      frontendPrimary: "deep_research",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)
  })

  it("传 frontendPrimary='step_by_step' 时路由正常派发", async () => {
    const req = makeRequest({
      query: "ACME 公司",
      traceId: "trace-p100-003",
      frontendPrimary: "step_by_step",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)
  })

  it("传 frontendPrimary='unknown' 时 400（zod 拒绝）", async () => {
    const req = makeRequest({
      query: "ACME 公司",
      traceId: "trace-p100-004",
      frontendPrimary: "unknown",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(400)
  })

  it("未传 frontendPrimary 时也正常派发（zod default='search'）", async () => {
    const req = makeRequest({
      query: "https://example.com",
      traceId: "trace-p100-005",
    })
    const res = await POST(req, {})
    expect(res.status).toBe(200)
  })
})