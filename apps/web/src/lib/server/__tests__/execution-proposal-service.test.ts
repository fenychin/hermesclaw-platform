/**
 * 执行提案服务单元测试 — 覆盖规范 G 节
 *
 * 测试域：
 *   1. createExecutionProposal：候选动作筛选 / 风险判定 / 门禁 / 审批 / 幂等 / 审计
 *   2. dispatchExecutionProposal：approved 派发 / 幂等 / 门禁重检 / 拒绝
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock：audit 留痕
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: async () => "test-user@hermesclaw.ai",
}))

// ============================================================
// Mock：guardrail 门禁（由各测试用例控制 ok/blocked）
// ============================================================
const mockCheckAutomationGate = vi.fn()
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (args: unknown) => mockCheckAutomationGate(args),
}))

// ============================================================
// Mock：approval（createApprovalCheckpoint 返回 checkpointId）
// ============================================================
const mockCreateApprovalCheckpoint = vi.fn()
vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: (args: unknown) => mockCreateApprovalCheckpoint(args),
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS: 24 * 60 * 60 * 1000,
}))

// ============================================================
// Mock：policy-snapshot-service
// ============================================================
const mockGetPolicySnapshot = vi.fn()
vi.mock("@/lib/server/policy-snapshot-service", () => ({
  getWorkspaceActivePolicySnapshotVersion: (wsId: string) => mockGetPolicySnapshot(wsId),
}))

// ============================================================
// Mock：logger
// ============================================================
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ============================================================
// Mock：openclaw-dispatch-adapter（dispatchExecutionProposal 依赖）
// dispatchApprovedTaskEnvelope 涉及 lease 获取 + executeApprovedProposal，
// 属于 OpenClaw 执行边界，在 dispatch 单测中应隔离
// ============================================================
const mockDispatchApprovedTaskEnvelope = vi.fn()
vi.mock("@/lib/server/openclaw-dispatch-adapter", () => ({
  dispatchApprovedTaskEnvelope: (args: unknown) =>
    mockDispatchApprovedTaskEnvelope(args),
}))

// ============================================================
// Mock：prisma — ExecutionProposal / Event / AnswerSnapshot / ApprovalCheckpoint
// ============================================================
const mockProposalCreate = vi.fn()
const mockProposalFindFirst = vi.fn()
const mockProposalFindUnique = vi.fn()
const mockProposalUpdateMany = vi.fn()
const mockEventCreate = vi.fn()
const mockAnswerSnapshotFindFirst = vi.fn()
const mockApprovalFindFirst = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    executionProposal: {
      create: (args: unknown) => mockProposalCreate(args),
      findFirst: (args: unknown) => mockProposalFindFirst(args),
      findUnique: (args: unknown) => mockProposalFindUnique(args),
      updateMany: (args: unknown) => mockProposalUpdateMany(args),
    },
    executionProposalEvent: {
      create: (args: unknown) => mockEventCreate(args),
    },
    answerSnapshot: {
      findFirst: (args: unknown) => mockAnswerSnapshotFindFirst(args),
    },
    approvalCheckpoint: {
      findFirst: (args: unknown) => mockApprovalFindFirst(args),
    },
  },
}))

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import {
  createExecutionProposal,
  AnswerNotFoundError,
} from "@/lib/server/execution-proposal-service"
import { dispatchExecutionProposal } from "@/lib/server/execution-proposal-dispatch-service"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// ============================================================
// 辅助：构造合法 AnswerSnapshot（含 executionCandidates）
// ============================================================
function makeAnswerSnapshot(overrides: Record<string, unknown> = {}) {
  const defaultAnswerViewModel = {
    version: "1.0.0",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    executiveSummary: ["这是回答摘要"],
    sections: [{
      sectionId: "sec-1",
      heading: "回答",
      bodyMarkdown: "内容",
      importance: "primary",
      collapsible: false,
      defaultExpanded: true,
      evidenceIds: [],
    }],
    tables: [],
    evidence: [],
    unverifiedClaims: [],
    governance: {
      automationLevel: "L2",
      riskLevel: "medium",
      approvalStatus: "not_required",
      eventStreamStatus: "not_started",
      receiptCompleteness: "not_applicable",
      auditTraceId: "trace-test-001",
    },
    quality: {
      structureScore: 0.9,
      readabilityScore: 0.8,
      evidenceCoverageScore: 0.5,
      formatValid: true,
      fallbackApplied: false,
      issues: [],
    },
    executionCandidates: [{
      actionId: "act-send-email",
      actionType: "trade.send-quotation",
      capabilityKey: "cap-send-email",
      capabilityType: "connector",
      label: "发送报价邮件",
      description: "通过 SMTP 发送报价邮件",
      inputSummary: "收件人: customer@example.com",
      isExternalAction: true,
      isIrreversible: false,
      industryPackId: "foreign-trade",
      riskLevel: "medium",
    }],
    createdAt: new Date().toISOString(),
  }

  const { answerViewModel: avmOverride, ...rest } = overrides as {
    answerViewModel?: Record<string, unknown>
  }

  return {
    id: "snap-001",
    workspaceId: "ws-test",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    requestId: "req-test-001",
    traceId: "trace-test-001",
    status: "completed",
    answerViewModel: avmOverride
      ? { ...defaultAnswerViewModel, ...avmOverride }
      : defaultAnswerViewModel,
    createdAt: new Date(),
    completedAt: new Date(),
    ...rest,
  }
}

// ============================================================
// 辅助：构造合法 ExecutionProposal DB 记录（用于 dispatch 测试）
// ============================================================
function makeProposalDbRecord(overrides: Record<string, unknown> = {}) {
  return {
    proposalId: "prop-test-001",
    workspaceId: "ws-test",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    requestedBy: "user-test-001",
    title: "执行提案: 发送报价邮件给客户",
    userIntentSummary: "发送报价邮件给客户",
    rationale: "基于 AnswerViewModel.executionCandidates 自动生成，共 1 个步骤，风险等级 medium，自动化等级 L2",
    status: "approved",
    automationLevel: "L2",
    riskLevel: "medium",
    requiresHumanApproval: false,
    approvalStatus: "not_required",
    approvalCheckpointId: null,
    steps: [{
      stepId: "step-1",
      capabilityKey: "cap-send-email",
      capabilityType: "connector",
      label: "发送报价邮件",
      description: "通过 SMTP 发送报价邮件",
      inputSummary: "收件人: customer@example.com",
      expectedEvidenceKinds: ["execution_event"],
      isExternalAction: true,
      isIrreversible: false,
      compensationStrategy: "manual",
      industryPackId: "foreign-trade",
      riskLevel: "medium",
    }],
    taskId: null,
    workflowRunId: null,
    workflowId: null,
    executionSummaryId: null,
    auditTraceId: "trace-test-001",
    idempotencyKey: "client-req-001",
    policySnapshotVersion: "1.0.0",
    blockedReason: null,
    failureReason: null,
    rollbackReason: null,
    dispatchedAt: null,
    completedAt: null,
    version: "1.0.0",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

// ============================================================
// 辅助：构造 CreateExecutionProposalInput
// ============================================================
function buildCreateInput(
  overrides: Partial<Parameters<typeof createExecutionProposal>[0]> = {},
) {
  return {
    workspaceId: "ws-test",
    actorId: "user-test-001",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    intent: {
      userIntentSummary: "发送报价邮件给客户",
      selectedActionIds: ["act-send-email"],
    },
    clientRequestId: "client-req-001",
    ...overrides,
  }
}

// ============================================================
// beforeEach：重置所有 mock + 设置默认值
// ============================================================
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", vi.fn())

  // 默认返回值
  mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })
  mockGetPolicySnapshot.mockResolvedValue("1.0.0")
  mockCreateApprovalCheckpoint.mockResolvedValue({ checkpointId: "acp-test-001" })
  mockProposalFindFirst.mockResolvedValue(null) // 无幂等命中
  mockProposalFindUnique.mockResolvedValue(null)
  mockAnswerSnapshotFindFirst.mockResolvedValue(makeAnswerSnapshot())
  mockProposalCreate.mockResolvedValue({ proposalId: "prop-test-001" })
  mockProposalUpdateMany.mockResolvedValue({ count: 1 })
  mockEventCreate.mockResolvedValue({})
  mockApprovalFindFirst.mockResolvedValue(null)
  // dispatchApprovedTaskEnvelope 默认返回 accepted=true
  mockDispatchApprovedTaskEnvelope.mockResolvedValue({
    accepted: true,
    rejectionReason: undefined,
    eventCount: 1,
    receiptCount: 1,
  })
})

// ============================================================
// createExecutionProposal 测试
// ============================================================
describe("createExecutionProposal", () => {
  // 1. 无 execution candidate 时返回 blocked
  it("无 execution candidate 时返回 blocked，blockedReason=EXECUTION_NOT_AVAILABLE", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(
      makeAnswerSnapshot({
        answerViewModel: { executionCandidates: [] },
      }),
    )

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.status).toBe("blocked")
    expect(result.blockedReason).toBe("EXECUTION_NOT_AVAILABLE")
    expect(result.approvalCheckpointId).toBeNull()

    // 不创建 proposal 记录
    expect(mockProposalCreate).not.toHaveBeenCalled()
  })

  // 2. selectedActionIds 不匹配时返回 blocked
  it("selectedActionIds 不匹配时返回 blocked，blockedReason=EXECUTION_NOT_AVAILABLE", async () => {
    const result = await createExecutionProposal(
      buildCreateInput({
        intent: {
          userIntentSummary: "发送报价邮件给客户",
          selectedActionIds: ["nonexistent-action"],
        },
      }),
    )

    expect(result.status).toBe("blocked")
    expect(result.blockedReason).toBe("EXECUTION_NOT_AVAILABLE")
    expect(mockProposalCreate).not.toHaveBeenCalled()
  })

  // 3. create proposal 不调用 OpenClaw
  it("create proposal 不调用 OpenClaw（无 fetch 调用）", async () => {
    await createExecutionProposal(buildCreateInput())

    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  // 4. L1/L2 风险通过 gate 时 status=approved
  it("L1/L2 风险通过 gate 时 status=approved", async () => {
    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.status).toBe("approved")
    expect(result.blockedReason).toBeNull()
    expect(result.approvalCheckpointId).toBeNull()
    expect(result.automationLevel).toBe("L2")
    expect(result.riskLevel).toBe("medium")

    // 不创建 ApprovalCheckpoint
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()

    // 持久化 proposal
    expect(mockProposalCreate).toHaveBeenCalledTimes(1)
    const createCall = mockProposalCreate.mock.calls[0][0] as { data: { status: string } }
    expect(createCall.data.status).toBe("approved")
  })

  // 5. L4 风险被 gate 阻断
  it("L4 风险被 gate 阻断，status=blocked，blockedReason=L4_FORBIDDEN", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(
      makeAnswerSnapshot({
        answerViewModel: {
          executionCandidates: [{
            actionId: "act-send-email",
            actionType: "trade.send-quotation",
            capabilityKey: "cap-send-email",
            capabilityType: "connector",
            label: "发送报价邮件",
            description: "通过 SMTP 发送报价邮件",
            inputSummary: "收件人: customer@example.com",
            isExternalAction: true,
            isIrreversible: false,
            industryPackId: "foreign-trade",
            riskLevel: "critical",
          }],
        },
      }),
    )

    mockCheckAutomationGate.mockResolvedValue({
      ok: false,
      level: "L4",
      response: new Response(JSON.stringify({ error: "L4_FORBIDDEN" }), { status: 403 }),
    })

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.status).toBe("blocked")
    expect(result.blockedReason).toBe("L4_FORBIDDEN")
    expect(result.automationLevel).toBe("L4")
    expect(result.riskLevel).toBe("critical")

    // L4 不创建 ApprovalCheckpoint
    expect(mockCreateApprovalCheckpoint).not.toHaveBeenCalled()

    // 持久化 status=blocked
    const createCall = mockProposalCreate.mock.calls[0][0] as { data: { status: string; blockedReason: string } }
    expect(createCall.data.status).toBe("blocked")
    expect(createCall.data.blockedReason).toBe("L4_FORBIDDEN")
  })

  // 6. L3 需要审批时创建 ApprovalCheckpoint
  it("L3 需要审批时创建 ApprovalCheckpoint，status=approval_required", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(
      makeAnswerSnapshot({
        answerViewModel: {
          executionCandidates: [{
            actionId: "act-send-email",
            actionType: "trade.send-quotation",
            capabilityKey: "cap-send-email",
            capabilityType: "connector",
            label: "发送报价邮件",
            description: "通过 SMTP 发送报价邮件",
            inputSummary: "收件人: customer@example.com",
            isExternalAction: true,
            isIrreversible: false,
            industryPackId: "foreign-trade",
            riskLevel: "high",
          }],
        },
      }),
    )

    mockCheckAutomationGate.mockResolvedValue({
      ok: false,
      level: "L3",
      response: new Response(JSON.stringify({ error: "REQUIRES_CONFIRMATION" }), { status: 409 }),
    })

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.status).toBe("approval_required")
    expect(result.automationLevel).toBe("L3")
    expect(result.riskLevel).toBe("high")

    // 创建 ApprovalCheckpoint
    expect(mockCreateApprovalCheckpoint).toHaveBeenCalledTimes(1)
    const cpCall = mockCreateApprovalCheckpoint.mock.calls[0][0] as {
      triggerReason: string
      proposalId: string
      riskLevel: string
      automationLevel: string
    }
    expect(cpCall.triggerReason).toBe("risk.level.high")
    expect(cpCall.proposalId).toBe(result.proposalId)

    // approvalCheckpointId 非空
    expect(result.approvalCheckpointId).toBe("acp-test-001")

    // 持久化 status=approval_required
    const createCall = mockProposalCreate.mock.calls[0][0] as { data: { status: string; approvalCheckpointId: string } }
    expect(createCall.data.status).toBe("approval_required")
    expect(createCall.data.approvalCheckpointId).toBe("acp-test-001")
  })

  // 7. 风险取最高值
  it("风险取最高值 — low + high → riskLevel=high", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(
      makeAnswerSnapshot({
        answerViewModel: {
          executionCandidates: [
            {
              actionId: "act-low",
              actionType: "trade.read",
              capabilityKey: "cap-read",
              capabilityType: "skill",
              label: "查询记录",
              description: "查询报价记录",
              inputSummary: "查询所有报价",
              isExternalAction: false,
              isIrreversible: false,
              industryPackId: "foreign-trade",
              riskLevel: "low",
            },
            {
              actionId: "act-high",
              actionType: "trade.send-quotation",
              capabilityKey: "cap-send-email",
              capabilityType: "connector",
              label: "发送报价邮件",
              description: "通过 SMTP 发送报价邮件",
              inputSummary: "收件人: customer@example.com",
              isExternalAction: true,
              isIrreversible: false,
              industryPackId: "foreign-trade",
              riskLevel: "high",
            },
          ],
        },
      }),
    )

    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L3" })

    const result = await createExecutionProposal(
      buildCreateInput({
        intent: {
          userIntentSummary: "查询并发送报价",
          selectedActionIds: ["act-low", "act-high"],
        },
      }),
    )

    expect(result.riskLevel).toBe("high")
    expect(result.automationLevel).toBe("L3")
  })

  // 8. 不可逆动作必须审批
  it("不可逆动作 → requiresHumanApproval=true", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(
      makeAnswerSnapshot({
        answerViewModel: {
          executionCandidates: [{
            actionId: "act-send-email",
            actionType: "trade.send-quotation",
            capabilityKey: "cap-send-email",
            capabilityType: "connector",
            label: "发送报价邮件",
            description: "通过 SMTP 发送报价邮件",
            inputSummary: "收件人: customer@example.com",
            isExternalAction: true,
            isIrreversible: true,
            industryPackId: "foreign-trade",
            riskLevel: "medium",
          }],
        },
      }),
    )

    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.requiresHumanApproval).toBe(true)
  })

  // 9. 幂等：相同 clientRequestId 返回已有 proposal
  it("幂等：相同 clientRequestId 返回已有 proposal，不创建新记录", async () => {
    const existingRecord = makeProposalDbRecord({
      proposalId: "prop-existing-001",
      status: "approved",
      idempotencyKey: "client-req-001",
    })
    mockProposalFindFirst.mockResolvedValue(existingRecord)

    const result = await createExecutionProposal(buildCreateInput())

    expect(result.proposalId).toBe("prop-existing-001")
    expect(result.status).toBe("approved")

    // 不创建新 proposal
    expect(mockProposalCreate).not.toHaveBeenCalled()
    // 不加载 AnswerSnapshot（幂等命中后直接返回）
    expect(mockAnswerSnapshotFindFirst).not.toHaveBeenCalled()
  })

  // 10. AnswerSnapshot 不存在时抛 AnswerNotFoundError
  it("AnswerSnapshot 不存在时抛 AnswerNotFoundError", async () => {
    mockAnswerSnapshotFindFirst.mockResolvedValue(null)

    await expect(createExecutionProposal(buildCreateInput())).rejects.toThrow(
      AnswerNotFoundError,
    )
  })

  // 11. 全部写操作有 AuditLog
  it("全部写操作有 AuditLog — REQUESTED + CREATED", async () => {
    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    await createExecutionProposal(buildCreateInput())

    // 写了 ANSWER_EXECUTION_PROPOSAL_REQUESTED
    const requestedCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.ANSWER_EXECUTION_PROPOSAL_REQUESTED,
    )
    expect(requestedCall).toBeDefined()

    // 写了 ANSWER_EXECUTION_PROPOSAL_CREATED
    const createdCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.ANSWER_EXECUTION_PROPOSAL_CREATED,
    )
    expect(createdCall).toBeDefined()
  })
})

// ============================================================
// dispatchExecutionProposal 测试
// ============================================================
describe("dispatchExecutionProposal", () => {
  // 12. approved 后 dispatch 创建 TaskEnvelope + WorkflowRun
  it("approved 后 dispatch 创建 TaskEnvelope + WorkflowRun，result.accepted=true", async () => {
    mockProposalFindFirst.mockResolvedValue(makeProposalDbRecord({ status: "approved" }))
    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    const result = await dispatchExecutionProposal({
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-001",
    })

    expect(result.accepted).toBe(true)
    expect(result.taskId).not.toBeNull()
    expect(result.workflowRunId).not.toBeNull()
    expect(result.status).toBe("queued")

    // proposal 更新为 dispatching → queued（两次 updateMany）
    expect(mockProposalUpdateMany).toHaveBeenCalledTimes(2)
  })

  // 13. 重复 dispatch 不产生第二个 run
  it("重复 dispatch 不产生第二个 run（幂等返回既有 taskId/workflowRunId）", async () => {
    mockProposalFindFirst.mockResolvedValue(
      makeProposalDbRecord({
        status: "queued",
        taskId: "task-existing-001",
        workflowRunId: "run-existing-001",
        dispatchedAt: new Date(),
      }),
    )

    const result = await dispatchExecutionProposal({
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-002",
    })

    expect(result.accepted).toBe(true)
    expect(result.taskId).toBe("task-existing-001")
    expect(result.workflowRunId).toBe("run-existing-001")

    // 不创建新的 run（不调用 updateMany）
    expect(mockProposalUpdateMany).not.toHaveBeenCalled()
    // 不重新检查 gate
    expect(mockCheckAutomationGate).not.toHaveBeenCalled()
  })

  // 14. approval pending 禁止 dispatch
  it("approval pending 禁止 dispatch，rejectionReason=PROPOSAL_NOT_APPROVED", async () => {
    mockProposalFindFirst.mockResolvedValue(
      makeProposalDbRecord({
        status: "approval_required",
        approvalStatus: "pending",
        approvalCheckpointId: "acp-test-001",
      }),
    )

    const result = await dispatchExecutionProposal({
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-003",
    })

    expect(result.accepted).toBe(false)
    expect(result.rejectionReason).toBe("PROPOSAL_NOT_APPROVED")
    expect(result.taskId).toBeNull()
    expect(result.workflowRunId).toBeNull()
  })

  // 15. approved 后仍重新过 gate
  it("approved 后 dispatch 仍重新过 gate", async () => {
    mockProposalFindFirst.mockResolvedValue(makeProposalDbRecord({ status: "approved" }))
    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    await dispatchExecutionProposal({
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-004",
    })

    // gate 被重新调用
    expect(mockCheckAutomationGate).toHaveBeenCalledTimes(1)
    const gateCall = mockCheckAutomationGate.mock.calls[0][0] as {
      automationLevel: string
      riskLevel: string
      confirmed: boolean
      actionName: string
    }
    expect(gateCall.actionName).toBe("执行提案调度")
  })

  // 16. dispatch 不接受 connectorId 覆盖
  it("dispatch 不接受 connectorId 覆盖（输入无 connectorId，TaskEnvelope 无 connectorId）", async () => {
    mockProposalFindFirst.mockResolvedValue(makeProposalDbRecord({ status: "approved" }))
    mockCheckAutomationGate.mockResolvedValue({ ok: true, level: "L2" })

    const result = await dispatchExecutionProposal({
      workspaceId: "ws-test",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-005",
    })

    expect(result.accepted).toBe(true)

    // 验证 TASK_DISPATCH 审计的 contextSnapshot 不包含 connectorId
    const dispatchAudit = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.TASK_DISPATCH,
    )
    expect(dispatchAudit).toBeDefined()
    const auditArg = dispatchAudit![0] as { contextSnapshot: Record<string, unknown> }
    expect(auditArg.contextSnapshot).not.toHaveProperty("connectorId")

    // 验证 updateMany data 不包含 connectorId
    for (const call of mockProposalUpdateMany.mock.calls) {
      const args = call[0] as { data: Record<string, unknown> }
      expect(args.data).not.toHaveProperty("connectorId")
    }
  })

  // 17. proposal 与 workspace 不匹配拒绝
  it("proposal 与 workspace 不匹配拒绝，rejectionReason=PROPOSAL_NOT_FOUND", async () => {
    // getExecutionProposal 查不到（findFirst 返回 null）
    mockProposalFindFirst.mockResolvedValue(null)

    const result = await dispatchExecutionProposal({
      workspaceId: "ws-other",
      proposalId: "prop-test-001",
      actorId: "user-test-001",
      clientRequestId: "client-req-dispatch-006",
    })

    expect(result.accepted).toBe(false)
    expect(result.rejectionReason).toBe("PROPOSAL_NOT_FOUND")
  })
})
