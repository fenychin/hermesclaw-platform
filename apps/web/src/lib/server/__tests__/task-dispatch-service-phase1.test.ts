/**
 * Phase 1 单元测试：聊天意图分流闭环
 *
 * 覆盖三个核心场景：
 *   1. 纯问答不调度（answer 短路，不创建 Task/WorkflowRun）
 *   2. 交付请求创建 TaskEnvelope/WorkflowRun（复用现有派发链路）
 *   3. 重复 taskId 不重复执行（幂等命中，返回已有结果）
 *
 * 设计原则：
 *   - classifyChatIntent 走真实实现（纯规则函数，无 LLM 依赖），验证 Industry Pack 层语义正确
 *   - parseIntentToTaskEnvelope 走 mock（避免 LLM 调用），聚焦 dispatch 闭环逻辑
 *   - 所有外部依赖（prisma / audit / guardrail / runtime-engine / execution-summary-store）全 mock
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1 审计留痕要求。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { TaskEnvelopeSchema, AuditAction } from "@orrix/agent-os/event-contracts"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"

// ============================================================
// Mock：叶子依赖（避免 intent-service 模块加载时的 LLM/外部调用）
// 与 intent-service.test.ts 保持一致的 mock 策略
// ============================================================

vi.mock("@/lib/server/llm-provider", () => ({
  callAnthropicStructured: vi.fn(),
  callDeepSeekJson: vi.fn(),
  callLlmText: vi.fn(),
  resolveLlmProvider: vi.fn(),
  isProviderAvailable: vi.fn(() => false),
}))

vi.mock("@/lib/server/model-router", () => ({
  selectModel: vi.fn(),
}))

vi.mock("@orrix/agent-os/adapter", () => ({
  isTavilyAvailable: vi.fn(() => false),
}))

vi.mock("@/lib/server/industry-pack-loader", () => ({
  loadManifest: vi.fn(),
}))

vi.mock("@/lib/server/reasoning-trace", () => ({
  withTraceStep: vi.fn(async <T>(_trace: unknown, _step: unknown, fn: () => Promise<T>) => fn()),
}))

// ============================================================
// Mock：delivery-plan-service — Phase 2 集成后 dispatchTaskFromChat 调用 createDeliveryPlan
// 默认返回 dispatched（L1/L2 放行），各测试用例可覆盖
// ============================================================
const mockCreateDeliveryPlan = vi.fn()
vi.mock("@/lib/server/delivery-plan-service", () => ({
  createDeliveryPlan: (args: unknown) => mockCreateDeliveryPlan(args),
}))

// ============================================================
// Mock：intent-service — 保留 classifyChatIntent 真实实现（纯规则），
//        仅覆盖 parseIntentToTaskEnvelope（避免 LLM 调用）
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
// Mock：audit 留痕（writeAuditLog / createAuditEntry / updateAuditEntry / actorFromSession）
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

// ============================================================
// Mock：guardrail 门禁（checkAutomationGate 默认放行 L2）
// ============================================================
const mockCheckAutomationGate = vi.fn()
vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (args: unknown) => mockCheckAutomationGate(args),
  // P1-2：主链新增 envelope 等级封顶校验，测试默认放行（封顶逻辑由 guardrail 自身测试覆盖）
  validateTaskAutomationLevel: vi.fn(async () => undefined),
}))

// ============================================================
// Mock：runtime-engine（dispatchEnvelope 返回 runId；executeWorkflowRun 空转）
// ============================================================
const mockDispatchEnvelope = vi.fn()
vi.mock("@/lib/server/workflow/runtime-engine", () => ({
  dispatchEnvelope: (args: unknown) => mockDispatchEnvelope(args),
  executeWorkflowRun: vi.fn(async () => undefined),
}))

// ============================================================
// Mock：execution-summary-store（治理闭环汇总）
// ============================================================
vi.mock("@/lib/server/execution-summary-store", () => ({
  storeExecutionSummary: vi.fn(async () => undefined),
  computeExecutionSummaryAggregates: vi.fn(async () => ({
    eventCount: 0,
    receiptHashes: [],
  })),
}))

// ============================================================
// Mock：logger
// ============================================================
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// ============================================================
// Mock：prisma — 覆盖 dispatchTaskFromChat 触达的所有模型
// ============================================================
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

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import { dispatchTaskFromChat } from "@/lib/server/task-dispatch-service"

// ============================================================
// 辅助：构造合法 TaskEnvelope（供 parseIntentToTaskEnvelope mock 返回）
// ============================================================
function buildValidEnvelope(overrides: Partial<TaskEnvelope> = {}): TaskEnvelope {
  return TaskEnvelopeSchema.parse({
    taskId: "task-deliverable-001",
    workflowRunId: "run-deliverable-001",
    workspaceId: "ws-test-phase1",
    industryId: "ft-trade",
    agentId: "agent-test-001",
    actionType: "code.modify",
    input: { text: "帮我写代码生成一个 React 组件" },
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: "idem-phase1-001",
    callbackTarget: "workflow-callback",
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
    ...overrides,
  })
}

// ============================================================
// 场景 1：纯问答不调度
// ============================================================
describe("Phase 1 场景 1：纯问答不调度（answer 短路）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L2" })
  })

  it("未命中交付型关键词 → decision=answer，不创建 Task/WorkflowRun，不写 chat.delivery.requested", async () => {
    const inputText = "你好，请帮我解释一下什么是外贸询盘？"
    const result = await dispatchTaskFromChat({
      inputText,
      workspaceId: "ws-test-phase1",
      traceId: "trace-answer-001",
    })

    // 意图决策
    expect(result.intent.decision).toBe("answer")
    expect(result.intent.actionType).toBe("chat.answer")
    expect(result.intent.riskLevel).toBe("low")
    expect(result.intent.requiresApproval).toBe(false)

    // 闭环断言：不调度
    expect(result.dispatched).toBe(false)
    expect(result.taskId).toBeNull()
    expect(result.workflowRunId).toBeNull()
    expect(result.status).toBe("answer")
    expect(result.fallback).toBe(false)

    // 不创建 Task / 不派发 WorkflowRun
    expect(mockTaskCreate).not.toHaveBeenCalled()
    expect(mockDispatchEnvelope).not.toHaveBeenCalled()
    expect(mockTaskFindFirst).not.toHaveBeenCalled() // answer 短路在幂等检查之前

    // 审计：task.intent.classified 必写（所有请求都留痕）
    const classifyCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.TASK_INTENT_CLASSIFIED,
    )
    expect(classifyCall).toBeDefined()
    expect((classifyCall![0] as { traceId?: string }).traceId).toBe("trace-answer-001")

    // 审计：chat.delivery.requested 不应写（仅 deliverable 路径写）
    const deliveryCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.CHAT_DELIVERY_REQUESTED,
    )
    expect(deliveryCall).toBeUndefined()

    // 审计：task.dispatch 预记录不应写
    expect(mockCreateAuditEntry).not.toHaveBeenCalled()
  })
})

// ============================================================
// 场景 2：交付请求创建 TaskEnvelope/WorkflowRun
// ============================================================
describe("Phase 1 场景 2：交付请求创建 TaskEnvelope/WorkflowRun", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    // workspace 默认 L2
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L2" })
    // 幂等检查：首次调用，无已有 Task
    mockTaskFindFirst.mockResolvedValue(null)
    // 可用 Agent
    mockAgentFindMany.mockResolvedValue([
      { id: "agent-test-001", name: "Test Agent", industryId: "ft-trade", status: "idle" },
    ])
    // 已有 Project
    mockProjectFindFirst.mockResolvedValue({ id: "proj-test-001" })
    // 空 workflow（无节点 → pending 状态，不触发 executeWorkflowRun）
    mockWorkflowFindFirst.mockResolvedValue({
      id: "wf-test-001",
      name: "Test Workflow",
      nodes: "[]",
    })
    mockWorkflowRunUpdate.mockResolvedValue({ runId: "run-deliverable-001" })
    // 门禁放行
    mockCheckAutomationGate.mockResolvedValue({ ok: true, actor: "test-user@hermesclaw.dev", level: "L2" })
    // Phase 2: createDeliveryPlan 默认返回 dispatched（L1/L2 放行）
    mockCreateDeliveryPlan.mockResolvedValue({
      planId: "plan-phase1-002",
      version: 1,
      status: "dispatched",
      approvalCheckpointId: null,
      workflowRunId: null,
      requiresApproval: false,
      blocked: false,
      auditTraceId: null,
    })
    // 审计条目
    mockCreateAuditEntry.mockResolvedValue({ auditId: "audit-phase1-001" })
  })

  it("命中 code.modify 关键词 → 创建 Task + WorkflowRun，写全三类审计", async () => {
    const inputText = "帮我写代码生成一个 React 组件"
    const envelope = buildValidEnvelope()
    mockParseIntentToTaskEnvelope.mockResolvedValue(envelope)
    mockDispatchEnvelope.mockResolvedValue({
      run: { runId: "run-deliverable-001" },
      envelopeTaskId: envelope.taskId,
    })

    const result = await dispatchTaskFromChat({
      inputText,
      workspaceId: "ws-test-phase1",
      traceId: "trace-deliverable-001",
    })

    // 意图决策
    expect(result.intent.decision).toBe("deliverable")
    expect(result.intent.actionType).toBe("code.modify")

    // 闭环断言：已调度
    expect(result.dispatched).toBe(true)
    expect(result.taskId).toBe(envelope.taskId)
    expect(result.workflowRunId).toBe("run-deliverable-001")
    expect(result.status).toBe("pending") // 空 workflow → pending
    expect(result.fallback).toBe(false)

    // 复用现有链路：Task 已创建
    expect(mockTaskCreate).toHaveBeenCalledTimes(1)
    const createCall = mockTaskCreate.mock.calls[0][0] as { data: { id: string; workspaceId: string; status: string } }
    expect(createCall.data.id).toBe(envelope.taskId)
    expect(createCall.data.workspaceId).toBe("ws-test-phase1")

    // 复用现有链路：dispatchEnvelope 已派发
    expect(mockDispatchEnvelope).toHaveBeenCalledTimes(1)

    // 审计：task.intent.classified 必写
    const classifyCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.TASK_INTENT_CLASSIFIED,
    )
    expect(classifyCall).toBeDefined()
    expect((classifyCall![0] as { traceId?: string }).traceId).toBe("trace-deliverable-001")

    // 审计：chat.delivery.requested 必写
    const deliveryCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.CHAT_DELIVERY_REQUESTED,
    )
    expect(deliveryCall).toBeDefined()
    expect((deliveryCall![0] as { traceId?: string }).traceId).toBe("trace-deliverable-001")

    // 审计：task.dispatch 预记录 + 成功更新
    expect(mockCreateAuditEntry).toHaveBeenCalledTimes(1)
    const entryCall = mockCreateAuditEntry.mock.calls[0][0] as { action: string; targetId: string }
    expect(entryCall.action).toBe("task.dispatch")
    expect(entryCall.targetId).toBe(envelope.taskId)
    expect(mockUpdateAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ auditId: "audit-phase1-001", status: "success" }),
    )
  })

  it("命中 deploy 关键词（L2 低风险）→ 仍创建 Task/WorkflowRun", async () => {
    const inputText = "请部署这个项目到生产环境"
    const envelope = buildValidEnvelope({
      taskId: "task-deploy-001",
      workflowRunId: "run-deploy-001",
      actionType: "deploy",
    })
    mockParseIntentToTaskEnvelope.mockResolvedValue(envelope)
    mockDispatchEnvelope.mockResolvedValue({
      run: { runId: "run-deploy-001" },
      envelopeTaskId: envelope.taskId,
    })

    const result = await dispatchTaskFromChat({
      inputText,
      workspaceId: "ws-test-phase1",
      traceId: "trace-deploy-001",
    })

    // deploy 命中 HIGH_RISK_DELIVERABLE_PATTERN，L2 下动作内在风险为 high（P2 解耦：风险不随授权等级降级）
    expect(result.intent.decision).toBe("deliverable")
    expect(result.intent.actionType).toBe("deploy")
    expect(result.intent.riskLevel).toBe("high")
    expect(result.dispatched).toBe(true)
    expect(result.taskId).toBe("task-deploy-001")
  })
})

// ============================================================
// 场景 3：重复 taskId 不重复执行（幂等命中）
// ============================================================
describe("Phase 1 场景 3：重复 taskId 不重复执行（幂等命中）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L2" })
  })

  it("同一 taskId 二次调用 → 命中已有 Task，不重复创建/派发，写幂等审计", async () => {
    const idempotentTaskId = "task-idem-phase1-001"
    const existingRunId = "run-idem-phase1-001"

    // 幂等命中：prisma.task.findFirst 返回已有 Task
    mockTaskFindFirst.mockResolvedValue({
      id: idempotentTaskId,
      relatedId: existingRunId,
      status: "IN_PROGRESS",
    })

    const result = await dispatchTaskFromChat({
      inputText: "帮我写代码生成一个脚本",
      workspaceId: "ws-test-phase1",
      taskId: idempotentTaskId,
      traceId: "trace-idem-001",
    })

    // 意图决策：仍为 deliverable（分类在幂等检查之前）
    expect(result.intent.decision).toBe("deliverable")
    expect(result.intent.actionType).toBe("code.modify")

    // 闭环断言：标记已派发，但返回已有 ID
    expect(result.dispatched).toBe(true)
    expect(result.taskId).toBe(idempotentTaskId)
    expect(result.workflowRunId).toBe(existingRunId)
    expect(result.fallback).toBe(false)

    // 关键：不重复创建 Task / 不重复派发 WorkflowRun
    expect(mockTaskCreate).not.toHaveBeenCalled()
    expect(mockDispatchEnvelope).not.toHaveBeenCalled()
    expect(mockParseIntentToTaskEnvelope).not.toHaveBeenCalled()

    // 审计：task.intent.classified 仍写（分类阶段在幂等检查之前）
    const classifyCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.TASK_INTENT_CLASSIFIED,
    )
    expect(classifyCall).toBeDefined()

    // 审计：task.dispatch 写幂等命中记录
    const dispatchAuditCall = mockWriteAuditLog.mock.calls.find(
      (c) =>
        (c[0] as { action: string }).action === AuditAction.TASK_DISPATCH &&
        (c[0] as { detail: string }).detail.includes("幂等命中"),
    )
    expect(dispatchAuditCall).toBeDefined()
    expect((dispatchAuditCall![0] as { contextSnapshot: { idempotent: boolean } }).contextSnapshot.idempotent).toBe(true)

    // 审计：chat.delivery.requested 不应写（幂等短路在 delivery.requested 之前）
    const deliveryCall = mockWriteAuditLog.mock.calls.find(
      (c) => (c[0] as { action: string }).action === AuditAction.CHAT_DELIVERY_REQUESTED,
    )
    expect(deliveryCall).toBeUndefined()

    // 不创建 task.dispatch 预记录（createAuditEntry 不被调用）
    expect(mockCreateAuditEntry).not.toHaveBeenCalled()
  })

  it("幂等检查使用 workspaceId 隔离 — 不同 workspace 同 taskId 不命中", async () => {
    const idempotentTaskId = "task-cross-ws-001"

    // 模拟：findFirst 在带 workspaceId 过滤时返回 null（跨工作空间不存在）
    mockTaskFindFirst.mockResolvedValue(null)
    mockAgentFindMany.mockResolvedValue([
      { id: "agent-other-ws", name: "Other WS Agent", industryId: "general", status: "idle" },
    ])
    mockProjectFindFirst.mockResolvedValue({ id: "proj-other-ws" })
    mockWorkflowFindFirst.mockResolvedValue({ id: "wf-other-ws", name: "Auto", nodes: "[]" })
    mockWorkflowRunUpdate.mockResolvedValue({ runId: "run-other-ws" })
    mockCheckAutomationGate.mockResolvedValue({ ok: true, actor: "test-user", level: "L2" })
    mockCreateAuditEntry.mockResolvedValue({ auditId: "audit-cross-ws" })
    // Phase 2: createDeliveryPlan 返回 dispatched（L2 放行）
    mockCreateDeliveryPlan.mockResolvedValue({
      planId: "plan-cross-ws",
      version: 1,
      status: "dispatched",
      approvalCheckpointId: null,
      workflowRunId: "run-other-ws",
      requiresApproval: false,
      blocked: false,
      auditTraceId: null,
    })

    const envelope = buildValidEnvelope({
      taskId: idempotentTaskId,
      workflowRunId: "run-other-ws",
      workspaceId: "ws-other",
    })
    mockParseIntentToTaskEnvelope.mockResolvedValue(envelope)
    mockDispatchEnvelope.mockResolvedValue({ run: { runId: "run-other-ws" }, envelopeTaskId: idempotentTaskId })

    const result = await dispatchTaskFromChat({
      inputText: "帮我写代码生成一个工具函数",
      workspaceId: "ws-other",
      taskId: idempotentTaskId,
      traceId: "trace-cross-ws-001",
    })

    // 未命中幂等 → 正常创建
    expect(result.dispatched).toBe(true)
    expect(result.taskId).toBe(idempotentTaskId)
    expect(mockTaskCreate).toHaveBeenCalledTimes(1)

    // 验证幂等查询带 workspaceId 过滤（防跨租户）
    const findFirstCall = mockTaskFindFirst.mock.calls[0][0] as { where: { id: string; workspaceId: string } }
    expect(findFirstCall.where.id).toBe(idempotentTaskId)
    expect(findFirstCall.where.workspaceId).toBe("ws-other")
  })
})
