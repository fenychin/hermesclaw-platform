// @vitest-environment jsdom
/**
 * useExecutionProposal Hook 测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖单提案 fetch / dispatch / cancel / rollback / 错误映射 / clientRequestId 契约。
 *
 * 合同约束：
 * - 只调用 /api/execution-proposals/ 路径，不调用 connector / OpenClaw API
 * - dispatch / cancel / rollback 成功后 refresh
 * - clientRequestId 为 UUID 格式
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, waitFor, act } from "@testing-library/react"
import { useExecutionProposal } from "@/hooks/use-execution-proposal"
import {
  EXECUTION_PROPOSAL_VERSION,
  type ExecutionProposal,
} from "@orrix/agent-os/event-contracts"

const mockFetch = vi.fn()
vi.stubGlobal("fetch", mockFetch)

// ─── 辅助函数 ─────────────────────────────────────────────────────

function makeProposalDetail(
  overrides: Partial<ExecutionProposal> = {},
): ExecutionProposal {
  return {
    version: EXECUTION_PROPOSAL_VERSION,
    proposalId: "prop-test-001",
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    workspaceId: "ws-test-001",
    requestedBy: "user-test-001",
    title: "测试执行提案",
    userIntentSummary: "发送通知邮件",
    rationale: "依据 AnswerViewModel.executionCandidates 创建",
    status: "approved",
    automationLevel: "L2",
    riskLevel: "medium",
    requiresHumanApproval: false,
    approvalStatus: "approved",
    approvalCheckpointId: null,
    steps: [
      {
        stepId: "step-001",
        capabilityKey: "email-connector",
        capabilityType: "connector",
        label: "发送邮件",
        description: "发送通知邮件给收件人",
        inputSummary: "收件人：user@example.com",
        expectedEvidenceKinds: ["email_receipt"],
        isExternalAction: true,
        isIrreversible: false,
        compensationStrategy: "none",
        industryPackId: "pack-001",
        riskLevel: "medium",
      },
    ],
    taskId: null,
    workflowRunId: null,
    workflowId: null,
    executionSummaryId: null,
    auditTraceId: "trace-test-001",
    idempotencyKey: "idem-001",
    policySnapshotVersion: "1.0.0",
    blockedReason: null,
    failureReason: null,
    rollbackReason: null,
    createdAt: "2026-07-14T00:00:00+08:00",
    updatedAt: "2026-07-14T00:00:00+08:00",
    dispatchedAt: null,
    completedAt: null,
    ...overrides,
  }
}

function mockJsonResponse(
  body: unknown,
  init: { ok?: boolean; status?: number } = {},
): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

// ─── 测试 ─────────────────────────────────────────────────────────

describe("useExecutionProposal — 单提案状态管理", () => {
  beforeEach(() => {
    mockFetch.mockReset()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it("初始化时 proposalId=null 不发请求", () => {
    renderHook(() => useExecutionProposal({ proposalId: null }))
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("enabled=false 时不发请求", () => {
    renderHook(() =>
      useExecutionProposal({ proposalId: "prop-001", enabled: false }),
    )
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it("fetchProposal 成功获取 proposal 详情", async () => {
    const proposal = makeProposalDetail()
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({ success: true, data: proposal }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => {
      expect(result.current.proposal).not.toBeNull()
    })

    expect(result.current.proposal?.proposalId).toBe("prop-test-001")
    expect(result.current.isLoading).toBe(false)
    expect(result.current.error).toBeNull()
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/execution-proposals/prop-test-001",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it("fetchProposal 404 返回 PROPOSAL_NOT_FOUND 错误", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse(
        {
          success: false,
          error: "PROPOSAL_NOT_FOUND",
          message: "提案不存在",
        },
        { ok: false, status: 404 },
      ),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-missing" }),
    )

    await waitFor(() => {
      expect(result.current.error).not.toBeNull()
    })

    expect(result.current.error?.code).toBe("PROPOSAL_NOT_FOUND")
    expect(result.current.error?.retryable).toBe(false)
    expect(result.current.proposal).toBeNull()
  })

  it("dispatch 成功后触发 refresh", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "approved" }),
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: { accepted: true, rejectionReason: null },
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "queued" }),
      }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    let dispatchResult: { accepted: boolean; reason?: string } | undefined
    await act(async () => {
      dispatchResult = await result.current.dispatch()
    })

    expect(dispatchResult).toEqual({ accepted: true })

    const calls = mockFetch.mock.calls
    const dispatchCall = calls.find(
      (c) =>
        typeof c[0] === "string" &&
        (c[0] as string).endsWith("/dispatch") &&
        (c[1] as RequestInit)?.method === "POST",
    )
    expect(dispatchCall).toBeDefined()

    await waitFor(() => {
      const refreshCalls = mockFetch.mock.calls.filter(
        (c) =>
          typeof c[0] === "string" &&
          c[0] === "/api/execution-proposals/prop-test-001" &&
          ((c[1] as RequestInit)?.method ?? "GET") !== "POST",
      )
      // 初始 GET + refresh GET 至少 2 次
      expect(refreshCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it("cancel 成功后触发 refresh", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "running" }),
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: { accepted: true, rejectionReason: null },
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "cancelled" }),
      }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    let cancelResult: { accepted: boolean; reason?: string } | undefined
    await act(async () => {
      cancelResult = await result.current.cancel()
    })

    expect(cancelResult).toEqual({ accepted: true })
    const cancelCall = mockFetch.mock.calls.find(
      (c) =>
        typeof c[0] === "string" &&
        (c[0] as string).endsWith("/cancel") &&
        (c[1] as RequestInit)?.method === "POST",
    )
    expect(cancelCall).toBeDefined()
  })

  it("rollback 成功后触发 refresh", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "completed" }),
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: { accepted: true, rejectionReason: null },
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "rolled_back" }),
      }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    let rollbackResult: { accepted: boolean; reason?: string } | undefined
    await act(async () => {
      rollbackResult = await result.current.rollback("操作失误")
    })

    expect(rollbackResult).toEqual({ accepted: true })
    const rollbackCall = mockFetch.mock.calls.find(
      (c) =>
        typeof c[0] === "string" &&
        (c[0] as string).endsWith("/rollback") &&
        (c[1] as RequestInit)?.method === "POST",
    )
    expect(rollbackCall).toBeDefined()
    const rollbackBody = JSON.parse(
      (rollbackCall![1] as RequestInit).body as string,
    )
    expect(rollbackBody.rollbackReason).toBe("操作失误")
  })

  it("dispatch 409 返回 DISPATCH_REJECTED", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "approved" }),
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse(
        {
          success: false,
          error: "DISPATCH_REJECTED",
          message: "已被另一会话接受",
        },
        { ok: false, status: 409 },
      ),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    let dispatchResult: { accepted: boolean; reason?: string } | undefined
    await act(async () => {
      dispatchResult = await result.current.dispatch("token-abc")
    })

    expect(dispatchResult).toEqual({
      accepted: false,
      reason: "DISPATCH_REJECTED",
    })
    expect(result.current.error?.code).toBe("DISPATCH_REJECTED")
    expect(result.current.error?.retryable).toBe(false)
  })

  it("只调用 /api/execution-proposals/ 路径，不调用 connector API", async () => {
    mockFetch.mockResolvedValue(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail(),
      }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    await act(async () => {
      await result.current.dispatch()
    })
    await act(async () => {
      await result.current.cancel()
    })
    await act(async () => {
      await result.current.rollback("reason")
    })

    expect(mockFetch.mock.calls.length).toBeGreaterThan(0)
    for (const call of mockFetch.mock.calls) {
      const url = call[0] as string
      expect(url.startsWith("/api/execution-proposals/")).toBe(true)
      expect(url).not.toMatch(/connector|execute|openclaw/i)
    }
  })

  it("clientRequestId 是 UUID 格式", async () => {
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "approved" }),
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: { accepted: true },
      }),
    )
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: makeProposalDetail({ status: "queued" }),
      }),
    )

    const { result } = renderHook(() =>
      useExecutionProposal({ proposalId: "prop-test-001" }),
    )

    await waitFor(() => expect(result.current.proposal).not.toBeNull())

    await act(async () => {
      await result.current.dispatch()
    })

    const dispatchCall = mockFetch.mock.calls.find(
      (c) =>
        typeof c[0] === "string" &&
        (c[0] as string).endsWith("/dispatch") &&
        (c[1] as RequestInit)?.method === "POST",
    )
    expect(dispatchCall).toBeDefined()
    const body = JSON.parse(
      (dispatchCall![1] as RequestInit).body as string,
    )
    // UUID v4 格式：xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
    expect(body.clientRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
  })
})
