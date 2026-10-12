import { describe, it, expect, vi, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { POST } from "../route"

// Hoisted mocks
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  actorFromSession: vi.fn(),
  parseWizardIntent: vi.fn(),
  checkAutomationGate: vi.fn(),
  createApprovalCheckpoint: vi.fn(),
  captureSnapshot: vi.fn(),
  startCanary: vi.fn(),
  agentCreate: vi.fn(),
  agentUpdate: vi.fn(),
  harnessSnapshotFindFirst: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  deleteMany: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "test-user@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock("@/lib/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspace")>()
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: "ws-wizard-test",
        role: "MEMBER",
        userId: "u-wizard-test",
      })
    ),
  }
})

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: () => mocks.actorFromSession(),
  writeAuditLog: (...args: any[]) => mocks.writeAuditLog(...args),
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
}))

vi.mock("@/lib/server/reasoning-trace", () => ({
  createTrace: vi.fn(() => ({
    traceId: "trace-001",
    conversationId: "task-001",
    workspaceId: "ws-wizard-test",
    agentId: "agent-001",
    steps: [],
    createdAt: new Date().toISOString(),
  })),
  withTraceStep: vi.fn((_trace, _config, fn: any) => fn({ _pendingUpdate: {} })),
  finalizeTrace: vi.fn(),
}))

vi.mock("@/lib/server/intent-service", () => ({
  parseWizardIntent: (...args: any[]) => mocks.parseWizardIntent(...args),
}))

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (...args: any[]) => mocks.checkAutomationGate(...args),
}))

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (...args: any[]) => mocks.createApprovalCheckpoint(...args),
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS: 24 * 60 * 60 * 1000,
}))

vi.mock("@/lib/server/harness-snapshot", () => ({
  captureSnapshot: (...args: any[]) => mocks.captureSnapshot(...args),
}))

vi.mock("@/lib/server/canary", () => ({
  startCanary: (...args: any[]) => mocks.startCanary(...args),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn((fn: any) =>
      fn({
        agent: { create: mocks.agentCreate, update: mocks.agentUpdate, deleteMany: mocks.deleteMany },
      })
    ),
    agent: {
      create: mocks.agentCreate,
      update: mocks.agentUpdate,
      deleteMany: mocks.deleteMany,
      findUnique: mocks.findUnique,
    },
    harnessSnapshot: {
      findFirst: mocks.harnessSnapshotFindFirst,
    },
    workflow: { create: mocks.create, deleteMany: mocks.deleteMany },
    workflowRun: { create: mocks.create },
    executionEvent: { create: mocks.create },
    actionReceipt: { create: mocks.create },
  },
}))

function buildRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/agents/wizard-create", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

function buildParsedIntent(riskLevel: "low" | "medium" | "high" = "low") {
  return {
    actionType: "inquiry-grade",
    riskLevel,
    matchedSkills: [{ skillId: "inquiry-grade", displayName: "询盘分级", version: "1.0.0" }],
    confidence: 0.9,
  }
}

describe("POST /api/agents/wizard-create", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.actorFromSession.mockResolvedValue("test-user@hermesclaw.ai")
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.harnessSnapshotFindFirst.mockResolvedValue({ policySnapshotVersion: "1.0.0" })
    mocks.parseWizardIntent.mockResolvedValue(buildParsedIntent("low"))
    mocks.checkAutomationGate.mockResolvedValue({ ok: true, actor: "test-user@hermesclaw.ai", level: "L2" })
    mocks.captureSnapshot.mockResolvedValue({ snapshotId: "snapshot-001" })
    mocks.createApprovalCheckpoint.mockResolvedValue({ checkpointId: "acp-001" })
    mocks.startCanary.mockResolvedValue({ canaryId: "canary-001" })
    mocks.agentCreate.mockResolvedValue({ id: "agent-001" })
    mocks.agentUpdate.mockResolvedValue({ id: "agent-001" })
    mocks.create.mockResolvedValue({ id: "mock-create-id" })
  })

  it("合法 L2 请求创建智能体并返回 draft 结果", async () => {
    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: [],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.agentId).toBeDefined()
    expect(body.data.harnessId).toBe("snapshot-001")
    expect(body.data.taskId).toBeDefined()
    expect(body.data.workflowRunId).toBeDefined()
    expect(body.data.workflowRunId).toMatch(/^run-/)
    expect(body.data.automationLevel).toBe("L2")
    expect(body.data.harnessStatus).toBe("draft")
    expect(body.data.approvalRequired).toBe(false)
    expect(body.data.approvalCheckpointId).toBeNull()
    expect(body.data.canaryStatus).toBe("started")
    expect(body.data.executionSummary).toBeNull()
    expect(body.data.auditTraceId).toBe("trace-001")

    expect(mocks.startCanary).toHaveBeenCalled()
    expect(mocks.createApprovalCheckpoint).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "wizard.intent.parsed" })
    )
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agent.created" })
    )
  })

  it("高危风险触发 L3 门禁并创建 ApprovalCheckpoint", async () => {
    mocks.parseWizardIntent.mockResolvedValue(buildParsedIntent("high"))
    mocks.checkAutomationGate.mockResolvedValue({
      ok: false,
      level: "L3",
      response: new Response(JSON.stringify({ success: false, error: "L3_FORBIDDEN" }), { status: 409 }),
    })

    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: ["发送邮件前人工确认"],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.data.approvalRequired).toBe(true)
    expect(body.data.approvalCheckpointId).toBe("acp-001")
    expect(body.data.canaryStatus).toBe("pending_approval")
    expect(body.data.harnessStatus).toBe("draft")

    expect(mocks.createApprovalCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-wizard-test",
        triggerReason: ApprovalTriggerReason.AUTOMATION_LEVEL_L3_L4,
        automationLevel: "L3",
        riskLevel: "high",
      })
    )
    expect(mocks.startCanary).not.toHaveBeenCalled()
  })

  it("L4 风险直接拒绝并返回 403", async () => {
    mocks.parseWizardIntent.mockResolvedValue(buildParsedIntent("high"))
    mocks.checkAutomationGate.mockResolvedValue({
      ok: false,
      level: "L4",
      response: new Response(JSON.stringify({ success: false, error: "L4_FORBIDDEN" }), { status: 403 }),
    })

    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: ["inquiry-grade"],
      humanGates: ["发送邮件前人工确认"],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(mocks.agentCreate).not.toHaveBeenCalled()
    expect(mocks.captureSnapshot).not.toHaveBeenCalled()
  })

  it("workspaceId 不一致时返回 403", async () => {
    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-other",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("WORKSPACE_MISMATCH")
  })

  it("requestedBy 不一致时返回 403", async () => {
    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-other",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(403)
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("REQUESTED_BY_MISMATCH")
  })

  it("无激活 policy snapshot 时返回 400", async () => {
    mocks.harnessSnapshotFindFirst.mockResolvedValue(null)

    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("NO_ACTIVE_POLICY_SNAPSHOT")
  })

  it("请求体校验失败时返回 400", async () => {
    const req = buildRequest({
      goal: "",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.success).toBe(false)
  })

  it("意图解析失败时返回 500", async () => {
    mocks.parseWizardIntent.mockRejectedValue(new Error("LLM 调用失败"))

    const req = buildRequest({
      goal: "测试目标",
      selectedSkillIds: [],
      humanGates: [],
      workspaceId: "ws-wizard-test",
      industryId: "ft-trade",
      requestedBy: "u-wizard-test",
    })

    const res = await POST(req)
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.success).toBe(false)
  })
})
