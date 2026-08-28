/**
 * P1-1 修复回归测试：POST /api/hermes/task —— confirmed 客户端透传封堵
 *
 * 验证点：
 *   1. 客户端在 input JSON 内嵌 confirm=true 不能作为门禁确认依据（gate 收到 confirmed=false）
 *   2. L3 门禁拦截时写 hermes.task.gate.blocked 审计（fail-closed 且可追溯）
 *   3. 非 critical 任务不经过门禁，正常执行快速任务
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest"
import type { WorkspaceContext } from "@/lib/workspace"

// ===== Mock 声明 =====

const mockCheckAutomationGate = vi.fn()
const mockWriteAuditLog = vi.fn(async () => {})
const mockHandleQuickTask = vi.fn(async () => ({
  status: "ok",
  result: "快速任务结果",
  confidence: 0.9,
  suggestedActions: [],
}))
const mockWorkspaceFindUnique = vi.fn()

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => true,
}))

vi.mock("@/lib/server/validators", () => ({
  TaskExecuteSchema: {},
  validateBody: (body: unknown) => body,
}))

vi.mock("@orrix/agent-os/event-contracts", () => ({
  TypedTaskInputSchema: {
    safeParse: () => ({ success: true }),
  },
}))

vi.mock("@/lib/server/check-automation-gate", () => ({
  isCriticalActionType: (type: string) => type === "delete_customer_data",
  getCriticalActionTypes: () => ["delete_customer_data"],
}))

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: unknown) => handler,
}))

vi.mock("@/lib/server/model-router", () => ({
  selectModel: async () => ({ provider: "mock", model: "mock", reason: "test" }),
}))

vi.mock("@/lib/server/llm-provider", () => ({
  callLlmText: async () => "ok",
}))

vi.mock("@orrix/agent-os/sdk", () => ({
  loadIndustryPrompt: () => "mock-prompt",
}))

vi.mock("@orrix/agent-os/kernel", () => ({
  handleQuickTask: (input: unknown) => mockHandleQuickTask(input),
  TaskHandlerError: class extends Error {
    public readonly httpStatus: number
    constructor(message: string, httpStatus: number) {
      super(message)
      this.name = "TaskHandlerError"
      this.httpStatus = httpStatus
    }
  },
}))

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: async () => {},
}))

vi.mock("@/lib/system-prompts", () => ({
  TRADE_AGENT_PROMPTS: {},
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: (args: unknown) => mockWorkspaceFindUnique(args),
    },
    workflowRun: {
      create: async () => ({}),
    },
    executionEvent: {
      create: async () => ({}),
    },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { error: () => {}, info: () => {}, warn: () => {} },
}))

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (args: unknown) => mockCheckAutomationGate(args),
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: async () => "tester",
  createAuditEntry: async () => ({ ok: true, auditId: "audit-1" }),
  updateAuditEntry: async () => ({}),
}))

// ===== 被测路由（mock 就位后再导入） =====

import { POST } from "../route"

function makeRequest(input: unknown): Request {
  return new Request("http://localhost/api/hermes/task", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      taskType: "analysis",
      input: typeof input === "string" ? input : JSON.stringify(input),
    }),
  })
}

const ctx: WorkspaceContext = {
  workspaceId: "ws-1",
  role: "MEMBER",
  userId: "user-1",
}

/** 构造 L3 门禁拦截返回（与 guardrail.checkAutomationGate 真实拦截行为同构） */
function mockGateBlock() {
  mockCheckAutomationGate.mockResolvedValue({
    ok: false,
    level: "L3",
    response: Response.json(
      { success: false, error: "L3 高风险操作，需二次确认", requiresConfirmation: true },
      { status: 409 },
    ),
  })
}

describe("POST /api/hermes/task —— confirmed 透传封堵（P1-1）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkspaceFindUnique.mockResolvedValue({ automationLevel: "L3" })
  })

  it("P1-1 回归：客户端内嵌 confirm=true 不能作为门禁确认依据，gate 收到 confirmed=false 并被拦截", async () => {
    mockGateBlock()

    const res = await POST(
      makeRequest({ _type: "delete_customer_data", confirm: true, payload: { id: "c-1" } }),
      ctx,
    )

    expect(mockCheckAutomationGate).toHaveBeenCalledTimes(1)
    expect(mockCheckAutomationGate.mock.calls[0][0]).toMatchObject({
      automationLevel: "L3",
      riskLevel: "high",
      confirmed: false,
      actionName: "Hermes Task: delete_customer_data",
    })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.requiresConfirmation).toBe(true)
  })

  it("门禁拦截时写 hermes.task.gate.blocked 审计（fail-closed 可追溯）", async () => {
    mockGateBlock()

    await POST(makeRequest({ _type: "delete_customer_data", confirm: true }), ctx)

    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1)
    expect(mockWriteAuditLog.mock.calls[0][0]).toMatchObject({
      action: "hermes.task.gate.blocked",
      riskLevel: "high",
      workspaceId: "ws-1",
    })
  })

  it("非 critical 任务不经过门禁，正常执行快速任务", async () => {
    const res = await POST(makeRequest("请总结这份客户名单"), ctx)

    expect(mockCheckAutomationGate).not.toHaveBeenCalled()
    expect(mockHandleQuickTask).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe("ok")
  })
})
