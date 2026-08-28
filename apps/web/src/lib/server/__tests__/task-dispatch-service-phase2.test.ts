/**
 * Phase 2 集成测试：dispatchTaskFromChat 与 DeliveryPlan 审批门禁联动
 *
 * 覆盖场景：
 *   1. L1/L2 deliverable → createDeliveryPlan 返回 dispatched → 继续现有派发链路（创建 Task/WorkflowRun）
 *   2. L3 deliverable → createDeliveryPlan 返回 proposed+blocked → 短路返回 blocked，不创建 Task/WorkflowRun
 *   3. L4 deliverable → createDeliveryPlan 返回 cancelled+blocked → 短路返回 blocked，不创建 Task/WorkflowRun
 *   4. 结果包含 plan 字段（planId/version/status/approvalCheckpointId/requiresApproval/blocked）
 *
 * 本测试 mock delivery-plan-service 整个模块，聚焦 dispatchTaskFromChat 的分流逻辑。
 * delivery-plan-service 自身的单测在 delivery-plan-service.test.ts。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { TaskEnvelopeSchema, AuditAction } from "@orrix/agent-os/event-contracts"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"

// ============================================================
// Mock：intent-service（保留 classifyChatIntent 真实，mock parseIntent）
// ============================================================
const mockParseIntentToTaskEnvelope = vi.fn()
vi.mock("@/lib/server/intent-service", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/server/intent-service")>()
  return {
    ...actual,
    parseIntentToTaskEnvelope: (...args: unknown[]) => mockParseIntentToTaskEnvelope(...args),
  }
})

// ============================================================
// Mock：delivery-plan-service（核心：mock createDeliveryPlan 控制分流）
// ============================================================
const mockCreateDeliveryPlan = vi.fn()
vi.mock("@/lib/server/delivery-plan-service", () => ({
  createDeliveryPlan: (args: unknown) => mockCreateDeliveryPlan(args),
}))

// ============================================================
// Mock：audit / guardrail / runtime-engine / execution-summary-store / logger / prisma
// （与 task-dispatch-service-phase1.test.ts 一致的 mock 策略）
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
const mockCreateAuditEntry = vi.fn()
const mockUpdateAuditEntry = vi.fn(async () => undefined)
const mockActorFromSession = vi.fn(async () => "test-user@hermesclaw.dev")
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  createAuditEntry: (args: unknown) => mockCreateAuditEntry(args),
  updateAuditEntry: (args: unknown) => mockUpdateAuditEntry(args),
  actorFromSession: () => mockActorFromSession(),
}))

const mockCheckAutomationGate = vi.fn()
// P1-2：主链新增 envelope 等级封顶校验，测试默认放行（封顶逻辑由 guardrail 自身测试覆盖）
const mockValidateTaskAutomationLevel = vi.fn(async () => undefined)
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (args: unknown) => mockCheckAutomationGate(args),
  validateTaskAutomationLevel: (envelope: unknown, actor?: string) => mockValidateTaskAutomationLevel(envelope, actor),
}))

const mockDispatchEnvelope = vi.fn()
vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  dispatchEnvelope: (args: unknown) => mockDispatchEnvelope(args),
  executeWorkflowRun: vi.fn(async () => undefined),
}))

vi.mock("@/lib/server/execution-summary-store", () => ({
  storeExecutionSummary: vi.fn(async () => undefined),
  computeExecutionSummaryAggregates: vi.fn(async () => ({ eventCount: 0, receiptHashes: [] })),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

const mockWorkspaceFindUnique = vi.fn()
const mockTaskFindFirst = vi.fn()
const mockTaskCreate = vi.fn()
const mockAgentFindMany = vi.fn()
const mockWorkflowFindFirst = vi.fn()
const mockProjectFindFirst = vi.fn()
const mockWorkflowRunUpdate = vi.fn()
vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: { findUnique: (args: unknown) => mockWorkspaceFindUnique(args) },
    task: {
      findFirst: (args: unknown) => mockTaskFindFirst(args),
      create: (args: unknown) => mockTaskCreate(args),
    },
    agent: { findMany: (args: unknown) => mockAgentFindMany(args) },
    workflow: { findFirst: (args: unknown) => mockWorkflowFindFirst(args) },
    project: { findFirst: (args: unknown) => mockProjectFindFirst(args) },
    workflowRun: { update: (args: unknown) => mockWorkflowRunUpdate(args) },
  },
}))

// LLM 相关 mock（避免 intent-service 模块加载失败）
vi.mock("@/lib/server/llm-provider", () => ({
  callAnthropicStructured: vi.fn(),
  callDeepSeekJson: vi.fn(),
  callLlmText: vi.fn(),
  resolveLlmProvider: vi.fn(),
  isProviderAvailable: vi.fn(() => false),
}))
vi.mock("@/lib/server/model-router", () => ({ selectModel: vi.fn() }))
vi.mock("@orrix/agent-os/adapter", () => ({ isTavilyAvailable: vi.fn(() => false) }))
vi.mock("@/lib/server/industry-pack-loader", () => ({ loadManifest: vi.fn() }))
vi.mock("@/lib/server/reasoning-trace", () => ({
  withTraceStep: vi.fn(async <T>(_trace: unknown, _step: unknown, fn: () => Promise<T>) => fn()),
}))

// ============================================================
// 导入被测函数
// ============================================================
import { dispatchTaskFromChat } from "@/lib/server/task-dispatch-service"

// ============================================================
// 辅助
// ============================================================
function buildValidEnvelope(overrides: Partial<TaskEnvelope> = {}): TaskEnvelope {
  return TaskEnvelopeSchema.parse({
    taskId: "task-deliverable-002",
    workflowRunId: "run-deliverable-002",
    workspaceId: "ws-test-phase2",
    industryId: "ft-trade",
    agentId: "agent-test-002",
    actionType: "code.modify",
    input: { text: "帮我写代码生成一个 React 组件" },
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: "idem-phase2-001",
    callbackTarget: "workflow-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
    ...overrides,
  })
}

function setupL1L2Flow() {
  mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L2" })
  mockTaskFindFirst.mockResolvedValue(null)
  mockAgentFindMany.mockResolvedValue([
    { id: "agent-test-002", name: "Test Agent", industryId: "ft-trade", status: "idle" },
  ])
  mockProjectFindFirst.mockResolvedValue({ id: "proj-test-002" })
  mockWorkflowFindFirst.mockResolvedValue({ id: "wf-test-002", name: "Test", nodes: "[]" })
  mockWorkflowRunUpdate.mockResolvedValue({ runId: "run-deliverable-002" })
  mockCheckAutomationGate.mockResolvedValue({ ok: true, actor: "test-user", level: "L2" })
  mockCreateAuditEntry.mockResolvedValue({ auditId: "audit-phase2-001" })
}

// ============================================================
// 场景 1：L1/L2 deliverable → createDeliveryPlan dispatched → 继续派发链路
// ============================================================
describe("Phase 2 集成场景 1：L1/L2 自动派发", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupL1L2Flow()
  })

  it("L2 deliverable → plan dispatched → 创建 Task/WorkflowRun，结果含 plan 字段", async () => {
    const envelope = buildValidEnvelope()
    mockParseIntentToTaskEnvelope.mockResolvedValue(envelope)
    mockDispatchEnvelope.mockResolvedValue({ run: { runId: "run-deliverable-002" }, envelopeTaskId: envelope.taskId })
    mockCreateDeliveryPlan.mockResolvedValue({
      planId: "plan-l2-001",
      version: 1,
      status: "dispatched",
      approvalCheckpointId: null,
      workflowRunId: "run-deliverable-002",
      requiresApproval: false,
      blocked: false,
      auditTraceId: "trace-l2-001",
    })

    const result = await dispatchTaskFromChat({
      inputText: "帮我写代码生成一个 React 组件",
      workspaceId: "ws-test-phase2",
      traceId: "trace-l2-001",
    })

    // 意图分类
    expect(result.intent.decision).toBe("deliverable")

    // 派发成功
    expect(result.dispatched).toBe(true)
    expect(result.taskId).toBe(envelope.taskId)
    expect(result.workflowRunId).toBe("run-deliverable-002")

    // 结果含 plan 字段
    expect(result.plan).toBeDefined()
    expect(result.plan!.planId).toBe("plan-l2-001")
    expect(result.plan!.status).toBe("dispatched")
    expect(result.plan!.blocked).toBe(false)
    expect(result.plan!.requiresApproval).toBe(false)

    // 创建了 Task 和 WorkflowRun
    expect(mockTaskCreate).toHaveBeenCalledTimes(1)
    expect(mockDispatchEnvelope).toHaveBeenCalledTimes(1)

    // 调用了 createDeliveryPlan
    expect(mockCreateDeliveryPlan).toHaveBeenCalledTimes(1)
    const planCall = mockCreateDeliveryPlan.mock.calls[0][0] as { automationLevel: string; riskLevel: string; traceId: string }
    expect(planCall.automationLevel).toBe("L2")
    expect(planCall.traceId).toBe("trace-l2-001")

    // P1-2 回归：envelope 构建后必须经过等级封顶校验，且收到的是最终 envelope
    expect(mockValidateTaskAutomationLevel).toHaveBeenCalledTimes(1)
    expect(mockValidateTaskAutomationLevel.mock.calls[0][0]).toMatchObject({
      taskId: envelope.taskId,
      automationLevel: "L2",
    })
  })
})

// ============================================================
// 场景 2：L3 deliverable → plan proposed+blocked → 短路返回 blocked
// ============================================================
describe("Phase 2 集成场景 2：L3 审批阻断短路", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L3" })
  })

  it("L3 deliverable → plan proposed+blocked → 不创建 Task/WorkflowRun，返回 status=blocked", async () => {
    mockCreateDeliveryPlan.mockResolvedValue({
      planId: "plan-l3-001",
      version: 1,
      status: "proposed",
      approvalCheckpointId: "acp-l3-block-002",
      workflowRunId: "run-l3-002",
      requiresApproval: true,
      blocked: true,
      blockReason: "L3 高风险操作需二次确认，已创建审批检查点阻断执行",
      auditTraceId: "trace-l3-002",
    })

    const result = await dispatchTaskFromChat({
      inputText: "帮我发送邮件给所有客户",
      workspaceId: "ws-test-phase2",
      traceId: "trace-l3-002",
    })

    // 意图分类（email.send 命中 HIGH_RISK_DELIVERABLE_PATTERN → L3 high）
    expect(result.intent.decision).toBe("deliverable")
    expect(result.intent.actionType).toBe("email.send")

    // 短路返回 blocked
    expect(result.status).toBe("blocked")
    expect(result.dispatched).toBe(false)
    expect(result.checkpointId).toBe("acp-l3-block-002")

    // plan 字段
    expect(result.plan).toBeDefined()
    expect(result.plan!.status).toBe("proposed")
    expect(result.plan!.blocked).toBe(true)
    expect(result.plan!.approvalCheckpointId).toBe("acp-l3-block-002")

    // 关键：不创建 Task / 不派发 WorkflowRun（审批阻断实际执行）
    expect(mockTaskCreate).not.toHaveBeenCalled()
    expect(mockDispatchEnvelope).not.toHaveBeenCalled()
    expect(mockParseIntentToTaskEnvelope).not.toHaveBeenCalled()

    // 仍写 task.intent.classified + chat.delivery.requested 审计
    const classifyCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.TASK_INTENT_CLASSIFIED,
    )
    expect(classifyCall).toBeDefined()
    const deliveryCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.CHAT_DELIVERY_REQUESTED,
    )
    expect(deliveryCall).toBeDefined()
  })
})

// ============================================================
// 场景 3：L4 deliverable → plan cancelled+blocked → 短路返回 blocked
// ============================================================
describe("Phase 2 集成场景 3：L4 硬拒绝短路", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L4" })
  })

  it("L4 deliverable → plan cancelled+blocked → 不创建 Task/WorkflowRun，返回 status=blocked", async () => {
    mockCreateDeliveryPlan.mockResolvedValue({
      planId: "plan-l4-001",
      version: 1,
      status: "cancelled",
      approvalCheckpointId: null,
      workflowRunId: "run-l4-003",
      requiresApproval: true,
      blocked: true,
      blockReason: "L4 动作禁止系统自动审批，须在源业务系统人工发起",
      auditTraceId: "trace-l4-003",
    })

    const result = await dispatchTaskFromChat({
      inputText: "帮我删除数据库所有客户记录",
      workspaceId: "ws-test-phase2",
      traceId: "trace-l4-003",
    })

    // 意图分类（data.write 命中）
    expect(result.intent.decision).toBe("deliverable")
    expect(result.intent.actionType).toBe("data.write")

    // 短路返回 blocked
    expect(result.status).toBe("blocked")
    expect(result.dispatched).toBe(false)

    // L4 不创建 ApprovalCheckpoint（审批通道亦不得放行）
    expect(result.checkpointId).toBeUndefined()
    expect(result.plan!.approvalCheckpointId).toBeNull()
    expect(result.plan!.status).toBe("cancelled")
    expect(result.plan!.blockReason).toContain("L4")

    // 不创建 Task / 不派发 WorkflowRun
    expect(mockTaskCreate).not.toHaveBeenCalled()
    expect(mockDispatchEnvelope).not.toHaveBeenCalled()
  })
})
