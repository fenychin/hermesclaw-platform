/**
 * execute-approved-proposal 单元测试
 *
 * 覆盖规范 G 节场景：
 * 1. validateLease 合法/失效/吊销/工作区/作用域/风险/traceId 校验
 * 2. executeApprovedProposal lease 校验失败时不调用 connector
 * 3. executeApprovedProposal 事件流（run.started / run.completed / run.failed / partial）
 * 4. executeApprovedProposal 回执生成（success / failure）
 * 5. executeApprovedProposal 不写 AnswerViewModel（仅通过 callback 上报）
 * 6. executeApprovedProposal raw secret 脱敏
 */
import { describe, it, expect, vi } from "vitest"
import {
  executeApprovedProposal,
  validateLease,
} from "../execute-approved-proposal"
import type {
  TaskEnvelope,
  ConnectorLease,
  ExecutionProposalStep,
} from "@hermesclaw/event-contracts"

// ─── 辅助构造函数 ─────────────────────────────────────────────────────

/** 构造合法的 TaskEnvelope */
function makeEnvelope(overrides?: Partial<TaskEnvelope>): TaskEnvelope {
  return {
    taskId: "task-001",
    workflowRunId: "run-001",
    workspaceId: "ws-test",
    industryId: "industry-001",
    agentId: "agent-001",
    actionType: "email.send",
    input: { to: "user@example.com" },
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: "idem-001",
    callbackTarget: "callback-target",
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
    ...overrides,
  }
}

/** 构造合法的 ConnectorLease（默认通过所有校验） */
function makeLease(overrides?: Partial<ConnectorLease>): ConnectorLease {
  return {
    leaseId: "lease-001",
    taskId: "task-001",
    workspaceId: "ws-test",
    connectorId: "connector-email",
    runtimeId: "runtime-001",
    grantedAt: new Date(Date.now() - 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    scope: ["execute", "read"],
    maxRiskLevel: "high",
    status: "active",
    version: "1.0.0",
    traceId: "trace-001",
    ...overrides,
  }
}

/** 构造合法的 ExecutionProposalStep（默认外部动作、可逆、低风险） */
function makeStep(overrides?: Partial<ExecutionProposalStep>): ExecutionProposalStep {
  return {
    stepId: "step-001",
    capabilityKey: "connector.email.send",
    capabilityType: "connector",
    label: "发送邮件",
    description: "向客户发送邮件",
    inputSummary: "发送给 user@example.com",
    expectedEvidenceKinds: ["email-receipt"],
    isExternalAction: true,
    isIrreversible: false,
    compensationStrategy: "none",
    industryPackId: "pack-001",
    riskLevel: "low",
    ...overrides,
  }
}

/** 构造完整的 executeApprovedProposal 入参 */
function makeParams(overrides?: {
  envelope?: Partial<TaskEnvelope>
  lease?: Partial<ConnectorLease>
  steps?: ExecutionProposalStep[]
  connectorExecutor?: ReturnType<typeof vi.fn>
  eventCallback?: ReturnType<typeof vi.fn>
  receiptCallback?: ReturnType<typeof vi.fn>
}) {
  const connectorExecutor =
    overrides?.connectorExecutor ??
    vi.fn().mockResolvedValue({
      outcome: "success" as const,
      response: { data: "ok" },
    })
  const eventCallback = overrides?.eventCallback ?? vi.fn().mockResolvedValue(undefined)
  const receiptCallback =
    overrides?.receiptCallback ?? vi.fn().mockResolvedValue(undefined)

  return {
    envelope: makeEnvelope(overrides?.envelope),
    workflowRunId: "run-001",
    proposalId: "proposal-001",
    traceId: "trace-001",
    lease: makeLease(overrides?.lease),
    steps: overrides?.steps ?? [makeStep()],
    connectorExecutor,
    eventCallback,
    receiptCallback,
    workspaceId: "ws-test",
    runtimeId: "runtime-001",
  }
}

// ─── validateLease 测试 ─────────────────────────────────────────────

describe("validateLease", () => {
  /** validateLease 的基础校验参数 */
  const baseParams = {
    workspaceId: "ws-test",
    taskId: "task-001",
    workflowRunId: "run-001",
    traceId: "trace-001",
    requiredScope: ["execute"],
    requiredRiskLevel: "low",
  }

  it("1. 合法 lease 通过校验", () => {
    const lease = makeLease()
    const result = validateLease(lease, baseParams)
    expect(result.ok).toBe(true)
  })

  it("2. lease expired 拒绝（expiresAt 在过去）", () => {
    // status 仍为 active，但 expiresAt 已过期
    const lease = makeLease({
      status: "active",
      expiresAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    })
    const result = validateLease(lease, baseParams)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_EXPIRED")
    }
  })

  it("3. lease revoked 拒绝（status=revoked）", () => {
    const lease = makeLease({ status: "revoked" })
    const result = validateLease(lease, baseParams)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_REVOKED")
    }
  })

  it("4. workspace 不匹配拒绝", () => {
    const lease = makeLease({ workspaceId: "ws-other" })
    const result = validateLease(lease, baseParams)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_WORKSPACE_MISMATCH")
    }
  })

  it("5. scope 不足拒绝（requiredScope 包含 lease.scope 中没有的）", () => {
    // lease.scope 只含 read，但 require execute 与 write
    const lease = makeLease({ scope: ["read"] })
    const result = validateLease(lease, {
      ...baseParams,
      requiredScope: ["execute", "write"],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_SCOPE_INSUFFICIENT")
    }
  })

  it("6. risk 不足拒绝（lease.maxRiskLevel=low，requiredRiskLevel=high）", () => {
    const lease = makeLease({ maxRiskLevel: "low" })
    const result = validateLease(lease, {
      ...baseParams,
      requiredRiskLevel: "high",
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_RISK_INSUFFICIENT")
    }
  })

  it("7. traceId 不匹配拒绝", () => {
    // lease 携带的 traceId 与传入的不一致
    const lease = makeLease({ traceId: "trace-other" })
    const result = validateLease(lease, baseParams)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("LEASE_TRACE_MISMATCH")
    }
  })
})

// ─── executeApprovedProposal 测试 ───────────────────────────────────

describe("executeApprovedProposal", () => {
  it("8. lease 校验失败时不调用 connector，产生 failure receipt", async () => {
    const connectorExecutor = vi.fn().mockResolvedValue({ outcome: "success" })
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    const receiptCallback = vi.fn().mockResolvedValue(undefined)

    // lease 已被吊销，validateLease 会立即失败
    const result = await executeApprovedProposal(
      makeParams({
        lease: { status: "revoked" },
        connectorExecutor,
        eventCallback,
        receiptCallback,
      }),
    )

    // 关键断言：connector 未被调用
    expect(connectorExecutor).not.toHaveBeenCalled()
    // 返回 accepted=false，并附拒绝原因
    expect(result.accepted).toBe(false)
    expect(result.rejectionReason).toBe("LEASE_REVOKED")
    // 产生 failure receipt
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].outcome).toBe("failure")
    expect(result.receipts[0].failureReason).toBe("LEASE_REVOKED")
    expect(result.receipts[0].errorCode).toBe("LEASE_REVOKED")
    // receiptCallback 被调用一次（携带 failure receipt）
    expect(receiptCallback).toHaveBeenCalledTimes(1)
    // 同时也通过 eventCallback 上报了 run.failed
    const eventTypes = eventCallback.mock.calls.map((c) => c[0].eventType)
    expect(eventTypes).toContain("run.failed")
  })

  it("9. 发送 run.started 与终态事件", async () => {
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    await executeApprovedProposal(makeParams({ eventCallback }))

    const eventTypes = eventCallback.mock.calls.map((c) => c[0].eventType)
    // 必须包含 run.started
    expect(eventTypes).toContain("run.started")
    // 必须包含一个终态事件（run.completed 或 run.failed）
    const terminalEvents = eventTypes.filter(
      (t) => t === "run.completed" || t === "run.failed",
    )
    expect(terminalEvents.length).toBeGreaterThanOrEqual(1)
  })

  it("10. 成功外部动作生成 receipt（outcome=success）", async () => {
    const receiptCallback = vi.fn().mockResolvedValue(undefined)
    const result = await executeApprovedProposal(makeParams({ receiptCallback }))

    // 外部动作必须产生 receipt
    expect(receiptCallback).toHaveBeenCalledTimes(1)
    const receipt = receiptCallback.mock.calls[0][0]
    expect(receipt.outcome).toBe("success")
    expect(receipt.connectorId).toBe("connector.email.send")
    // 返回结果中也包含该 receipt
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].outcome).toBe("success")
  })

  it("11. 失败动作生成 failure receipt（outcome=failure）", async () => {
    const receiptCallback = vi.fn().mockResolvedValue(undefined)
    const connectorExecutor = vi.fn().mockResolvedValue({
      outcome: "failure",
      failureReason: "邮件发送失败",
      errorCode: "EMAIL_SEND_FAILED",
    })

    const result = await executeApprovedProposal(
      makeParams({ connectorExecutor, receiptCallback }),
    )

    expect(receiptCallback).toHaveBeenCalledTimes(1)
    const receipt = receiptCallback.mock.calls[0][0]
    expect(receipt.outcome).toBe("failure")
    expect(receipt.failureReason).toBe("邮件发送失败")
    expect(receipt.errorCode).toBe("EMAIL_SEND_FAILED")
    expect(receipt.retryable).toBe(true)
    expect(result.receipts[0].outcome).toBe("failure")
  })

  it("12. 不写 AnswerViewModel（eventCallback/receiptCallback 只接收 event/receipt 对象）", async () => {
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    const receiptCallback = vi.fn().mockResolvedValue(undefined)

    const result = await executeApprovedProposal(
      makeParams({ eventCallback, receiptCallback }),
    )

    // 验证 eventCallback 每次调用都收到 ExecutionEvent 形状的对象，且第 2/3 参数为 workspaceId / proposalId
    for (const call of eventCallback.mock.calls) {
      const event = call[0]
      expect(typeof event.eventId).toBe("string")
      expect(event.eventId.length).toBeGreaterThan(0)
      expect(typeof event.taskId).toBe("string")
      expect(typeof event.workflowRunId).toBe("string")
      expect(typeof event.runtimeId).toBe("string")
      expect(typeof event.eventType).toBe("string")
      expect(typeof event.status).toBe("string")
      expect(typeof event.timestamp).toBe("string")
      expect(event.payload).toBeDefined()
      expect(typeof event.payload).toBe("object")
      expect(typeof event.version).toBe("string")
      // 回调签名：event, workspaceId, proposalId
      expect(call[1]).toBe("ws-test")
      expect(call[2]).toBe("proposal-001")
    }

    // 验证 receiptCallback 每次调用都收到 ActionReceipt 形状的对象
    for (const call of receiptCallback.mock.calls) {
      const receipt = call[0]
      expect(typeof receipt.receiptId).toBe("string")
      expect(receipt.receiptId.length).toBeGreaterThan(0)
      expect(typeof receipt.taskId).toBe("string")
      expect(typeof receipt.workflowRunId).toBe("string")
      expect(typeof receipt.connectorId).toBe("string")
      expect(typeof receipt.idempotencyKey).toBe("string")
      expect(["success", "failure"]).toContain(receipt.outcome)
      expect(typeof receipt.executedAt).toBe("string")
      expect(receipt.response).toBeDefined()
      expect(typeof receipt.response).toBe("object")
      expect(typeof receipt.version).toBe("string")
      expect(call[1]).toBe("ws-test")
      expect(call[2]).toBe("proposal-001")
    }

    // 返回值只包含 accepted / rejectionReason / events / receipts，不含任何 AnswerViewModel 写入
    expect(Object.keys(result).sort()).toEqual(
      ["accepted", "events", "receipts", "rejectionReason"].sort(),
    )
  })

  it("13. 关键步骤失败生成 run.failed（不可逆步骤 failure）", async () => {
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    const connectorExecutor = vi.fn().mockResolvedValue({
      outcome: "failure",
      failureReason: "执行失败",
      errorCode: "EXEC_FAILED",
    })

    // 不可逆步骤失败：isIrreversible=true 会触发 criticalStepFailed
    const result = await executeApprovedProposal(
      makeParams({
        steps: [
          makeStep({
            stepId: "step-irreversible",
            isIrreversible: true,
            compensationStrategy: "manual",
            riskLevel: "medium",
          }),
        ],
        connectorExecutor,
        eventCallback,
      }),
    )

    const eventTypes = eventCallback.mock.calls.map((c) => c[0].eventType)
    // 终态事件应为 run.failed
    expect(eventTypes[eventTypes.length - 1]).toBe("run.failed")
    // 也应有 run.started
    expect(eventTypes).toContain("run.started")
    // accepted 仍为 true（执行已被接受，只是步骤失败）
    expect(result.accepted).toBe(true)
  })

  it("14. 部分失败生成 partial（一个步骤成功一个失败，均为非关键）", async () => {
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    // 第一个步骤成功，第二个步骤失败
    const connectorExecutor = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "success", response: { data: "ok" } })
      .mockResolvedValueOnce({
        outcome: "failure",
        failureReason: "失败",
        errorCode: "FAILED",
      })

    const result = await executeApprovedProposal(
      makeParams({
        steps: [
          makeStep({ stepId: "step-1", riskLevel: "low" }),
          makeStep({ stepId: "step-2", riskLevel: "low" }),
        ],
        connectorExecutor,
        eventCallback,
      }),
    )

    // 终态事件应为 run.completed，且 payload.result=partial
    const lastCall = eventCallback.mock.calls[eventCallback.mock.calls.length - 1]
    expect(lastCall[0].eventType).toBe("run.completed")
    expect(lastCall[0].payload.result).toBe("partial")
    // 两个外部动作各产生一个 receipt
    expect(result.receipts).toHaveLength(2)
    expect(result.accepted).toBe(true)
  })

  it("15. 全部成功生成 run.completed（payload.result=success）", async () => {
    const eventCallback = vi.fn().mockResolvedValue(undefined)
    const connectorExecutor = vi.fn().mockResolvedValue({
      outcome: "success",
      response: { data: "ok" },
    })

    const result = await executeApprovedProposal(
      makeParams({
        steps: [
          makeStep({ stepId: "step-1" }),
          makeStep({ stepId: "step-2" }),
        ],
        connectorExecutor,
        eventCallback,
      }),
    )

    const lastCall = eventCallback.mock.calls[eventCallback.mock.calls.length - 1]
    expect(lastCall[0].eventType).toBe("run.completed")
    expect(lastCall[0].payload.result).toBe("success")
    expect(result.accepted).toBe(true)
    expect(result.receipts).toHaveLength(2)
    expect(result.receipts.every((r) => r.outcome === "success")).toBe(true)
  })

  it("16. raw secret 不进入 receipt payload（authorization 字段被脱敏为 [REDACTED]）", async () => {
    const receiptCallback = vi.fn().mockResolvedValue(undefined)
    // connector 返回包含敏感字段的 response
    const connectorExecutor = vi.fn().mockResolvedValue({
      outcome: "success",
      response: {
        authorization: "Bearer super-secret-token",
        cookie: "session=abc123",
        data: "ok",
      },
    })

    const result = await executeApprovedProposal(
      makeParams({ connectorExecutor, receiptCallback }),
    )

    expect(receiptCallback).toHaveBeenCalledTimes(1)
    const receipt = receiptCallback.mock.calls[0][0]
    // 敏感字段必须被脱敏
    expect(receipt.response.authorization).toBe("[REDACTED]")
    expect(receipt.response.cookie).toBe("[REDACTED]")
    // 非敏感字段保留
    expect(receipt.response.data).toBe("ok")
    // 完整 response 序列化后不得包含原始 token
    expect(JSON.stringify(receipt.response)).not.toContain("super-secret-token")
    expect(JSON.stringify(receipt.response)).not.toContain("session=abc123")
    // 返回结果中的 receipts 也应已脱敏
    expect(result.receipts[0].response.authorization).toBe("[REDACTED]")
  })
})
