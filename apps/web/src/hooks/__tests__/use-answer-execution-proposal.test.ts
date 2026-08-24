// @vitest-environment jsdom
/**
 * useAnswerExecutionProposal Hook 测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖 Answer 级 proposals 读取 / canCreateProposal 门禁 / createProposal 成功与失败 / feature gate。
 *
 * 合同约束：
 * - explain-only answer（无 execution）hasProposals=false
 * - canCreateProposal 需要 executionCandidates 非空且 feature gate enabled
 * - createProposal 成功后添加新 proposal 到列表
 * - createProposal 失败设置 createError
 * - 不从 Markdown 推断执行动作
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import type {
  AnswerViewModel,
  ExecutionProposalProjection,
} from "@orrix/agent-os/event-contracts"
import { ANSWER_COMPOSITION_VERSION } from "@orrix/agent-os/event-contracts"

// Mock answer-runtime-gate，默认 enabled，可在测试中覆盖
vi.mock("@/lib/answer-runtime-gate", () => ({
  getAnswerRuntimeGate: vi.fn(() => ({ enabled: true })),
}))

import { getAnswerRuntimeGate } from "@/lib/answer-runtime-gate"
import { useAnswerExecutionProposal } from "@/hooks/use-answer-execution-proposal"

const mockFetch = vi.fn()
vi.stubGlobal("fetch", mockFetch)

// ─── 辅助函数 ─────────────────────────────────────────────────────

function makeAnswer(
  overrides: Partial<AnswerViewModel> = {},
): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    title: "测试回答标题",
    executiveSummary: ["这是执行摘要。"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "主要章节",
        bodyMarkdown: "这是正文内容。",
        importance: "primary",
        collapsible: false,
        defaultExpanded: true,
        evidenceIds: [],
      },
    ],
    tables: [],
    evidence: [],
    unverifiedClaims: [],
    governance: {
      automationLevel: "L1",
      riskLevel: "low",
      approvalStatus: "not_required",
      eventStreamStatus: "completed",
      receiptCompleteness: "not_applicable",
      auditTraceId: "trace-test-001",
    },
    quality: {
      structureScore: 0.9,
      readabilityScore: 0.85,
      evidenceCoverageScore: 0.8,
      formatValid: true,
      fallbackApplied: false,
      issues: [],
    },
    createdAt: "2026-07-14T00:00:00+08:00",
    completedAt: "2026-07-14T00:01:00+08:00",
    ...overrides,
  }
}

function makeProposal(
  overrides: Partial<ExecutionProposalProjection> = {},
): ExecutionProposalProjection {
  return {
    proposalId: "prop-test-001",
    title: "测试执行提案",
    status: "approved",
    automationLevel: "L2",
    riskLevel: "medium",
    approvalStatus: "approved",
    requiresHumanApproval: false,
    receiptCompleteness: "complete",
    updatedAt: "2026-07-14T00:00:00+08:00",
    ...overrides,
  }
}

function makeAnswerWithExecution(
  proposals: ExecutionProposalProjection[] = [],
): AnswerViewModel {
  return makeAnswer({
    executionCandidates:
      proposals.length > 0
        ? [
            {
              actionId: "act-001",
              actionType: "send_email",
              capabilityKey: "email-connector",
              capabilityType: "connector",
              label: "发送邮件",
              description: "发送通知邮件",
              inputSummary: "收件人：user@example.com",
              isExternalAction: true,
              isIrreversible: false,
              industryPackId: "pack-001",
              riskLevel: "medium",
            },
          ]
        : [],
    execution: proposals.length > 0 ? { proposals } : undefined,
  })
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

describe("useAnswerExecutionProposal — Answer 级提案管理", () => {
  beforeEach(() => {
    vi.mocked(getAnswerRuntimeGate).mockReturnValue({ enabled: true })
    mockFetch.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("explain-only answer（无 execution）hasProposals=false", () => {
    const answer = makeAnswer()
    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )
    expect(result.current.hasProposals).toBe(false)
    expect(result.current.proposals).toHaveLength(0)
  })

  it("有 execution.proposals 时 hasProposals=true", () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )
    expect(result.current.hasProposals).toBe(true)
    expect(result.current.proposals).toHaveLength(1)
    expect(result.current.proposals[0].proposalId).toBe("prop-test-001")
  })

  it("canCreateProposal 需要 executionCandidates 非空且 feature gate enabled", () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )
    expect(result.current.canCreateProposal).toBe(true)
  })

  it("canCreateProposal 在 executionCandidates 为空时为 false", () => {
    const answer = makeAnswer()
    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )
    expect(result.current.canCreateProposal).toBe(false)
  })

  it("feature gate 禁用时 canCreateProposal=false", () => {
    vi.mocked(getAnswerRuntimeGate).mockReturnValue({
      enabled: false,
      reason: "server_disabled",
    })
    const answer = makeAnswerWithExecution([makeProposal()])
    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )
    expect(result.current.canCreateProposal).toBe(false)
  })

  it("createProposal 成功后添加新 proposal 到列表", async () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse({
        success: true,
        data: {
          proposalId: "prop-new-002",
          status: "draft",
          automationLevel: "L3",
          riskLevel: "low",
          requiresHumanApproval: true,
        },
      }),
    )

    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )

    expect(result.current.proposals).toHaveLength(1)

    let createResult: { proposalId?: string; error?: string } | undefined
    await act(async () => {
      createResult = await result.current.createProposal({
        userIntentSummary: "发送通知邮件",
        selectedActionIds: ["act-001"],
      })
    })

    expect(createResult).toEqual({ proposalId: "prop-new-002" })
    expect(result.current.proposals).toHaveLength(2)
    expect(
      result.current.proposals.some((p) => p.proposalId === "prop-new-002"),
    ).toBe(true)
    expect(result.current.isCreating).toBe(false)
    expect(result.current.createError).toBeNull()

    // 验证请求体
    const call = mockFetch.mock.calls[0]
    expect(call[0]).toBe("/api/conversations/execution-proposals")
    expect((call[1] as RequestInit).method).toBe("POST")
    const body = JSON.parse((call[1] as RequestInit).body as string)
    expect(body.answerId).toBe("ans-test-001")
    expect(body.conversationId).toBe("conv-test-001")
    expect(body.intent.selectedActionIds).toEqual(["act-001"])
    expect(body.clientRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
  })

  it("createProposal 失败设置 createError", async () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    mockFetch.mockResolvedValueOnce(
      mockJsonResponse(
        {
          success: false,
          error: "INVALID_ACTION",
          message: "动作不可用",
        },
        { ok: false, status: 422 },
      ),
    )

    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )

    let createResult: { proposalId?: string; error?: string } | undefined
    await act(async () => {
      createResult = await result.current.createProposal({
        userIntentSummary: "发送通知邮件",
        selectedActionIds: ["act-001"],
      })
    })

    expect(createResult).toEqual({ error: "INVALID_ACTION" })
    expect(result.current.createError).toBe("动作不可用")
    expect(result.current.isCreating).toBe(false)
    // 失败不新增 proposal
    expect(result.current.proposals).toHaveLength(1)
  })

  it("不从 Markdown 推断执行动作", () => {
    // answer 的 Markdown 中提到"发送邮件"，但 executionCandidates 为空且无 execution
    const answer = makeAnswer({
      sections: [
        {
          sectionId: "sec-001",
          heading: "主要章节",
          bodyMarkdown: "请帮我发送一封邮件给 user@example.com。",
          importance: "primary",
          collapsible: false,
          defaultExpanded: true,
          evidenceIds: [],
        },
      ],
    })

    const { result } = renderHook(() =>
      useAnswerExecutionProposal({
        answer,
        conversationId: "conv-test-001",
      }),
    )

    // Markdown 中提到"发送邮件"，但 hook 不应推断出候选动作或提案
    expect(result.current.canCreateProposal).toBe(false)
    expect(result.current.hasProposals).toBe(false)
    expect(result.current.proposals).toHaveLength(0)
  })
})
