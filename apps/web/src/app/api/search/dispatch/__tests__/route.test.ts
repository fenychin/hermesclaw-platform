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
const mockWorkspaceSettingsFindUnique = vi.fn()
const mockApprovalCheckpointCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: {
      create: (...args: unknown[]) => mockSearchTaskCreate(...args),
    },
    workspaceSettings: {
      findUnique: (...args: unknown[]) => mockWorkspaceSettingsFindUnique(...args),
    },
    approvalCheckpoint: {
      create: (...args: unknown[]) => mockApprovalCheckpointCreate(...args),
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
    mockWorkspaceSettingsFindUnique.mockResolvedValue({
      defaultModel: "L2",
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
})