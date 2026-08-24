// @vitest-environment jsdom
/**
 * ExecutionProposalCard 单张执行提案卡片测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）+ N5（Security Tests）。
 *
 * 合同约束：
 * - 默认摘要展示四问（状态/风险/自动化/审批/步骤/回执完整度）
 * - 严格状态文案映射（14 个状态）
 * - blocked 显示阻断原因，不显示任何执行 CTA
 * - approved 仅显示「确认并提交 ORRIX Core」，不显示「立即执行」/「自动批准」
 * - receiptCompleteness=none/partial 不得显示「回执完整」
 * - 不调用 connector / OpenClaw API
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen } from "@testing-library/react"
import { ExecutionProposalCard } from "../execution-proposal-card"
import {
  EXECUTION_PROPOSAL_VERSION,
  type ExecutionProposal,
  type ExecutionProposalProjection,
  type ExecutionProposalStep,
} from "@orrix/agent-os/event-contracts"

// ─── 辅助函数：构造合法 ExecutionProposalProjection ─────────────────

function makeProposal(
  overrides: Partial<ExecutionProposalProjection> = {},
): ExecutionProposalProjection {
  return {
    proposalId: "prop-test-001",
    title: "测试执行提案",
    status: "draft",
    automationLevel: "L1",
    riskLevel: "low",
    approvalStatus: "not_required",
    requiresHumanApproval: false,
    receiptCompleteness: "not_applicable",
    updatedAt: "2026-07-14T00:00:00+08:00",
    ...overrides,
  }
}

// ─── 辅助函数：构造合法 ExecutionProposalStep ──────────────────────

function makeStep(
  overrides: Partial<ExecutionProposalStep> = {},
): ExecutionProposalStep {
  return {
    stepId: "step-001",
    capabilityKey: "cap-send-email",
    capabilityType: "connector",
    label: "发送邮件",
    description: "通过 SMTP 发送通知邮件",
    inputSummary: "收件人: user@example.com; 主题: 测试",
    expectedEvidenceKinds: ["execution_event"],
    isExternalAction: true,
    isIrreversible: false,
    compensationStrategy: "manual",
    industryPackId: "foreign-trade",
    riskLevel: "medium",
    ...overrides,
  }
}

// ─── 辅助函数：构造合法 ExecutionProposal（用于详情） ──────────────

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
    title: "发送报价邮件",
    userIntentSummary: "用户希望发送报价邮件给客户",
    rationale: "基于回答中的执行候选，选择发送邮件动作",
    status: "approved",
    automationLevel: "L2",
    riskLevel: "medium",
    requiresHumanApproval: false,
    approvalStatus: "not_required",
    approvalCheckpointId: null,
    steps: [makeStep()],
    taskId: null,
    workflowRunId: null,
    workflowId: null,
    executionSummaryId: null,
    auditTraceId: "trace-test-001",
    idempotencyKey: "idem-test-001",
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

beforeEach(() => {
  vi.spyOn(global, "fetch").mockImplementation(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: true, mock: true }),
    json: async () => ({ success: true, mock: true }),
  }) as Response)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ─── 默认摘要（四问） ──────────────────────────────────────────────

describe("ExecutionProposalCard — 默认摘要（四问）", () => {
  it("显示状态/风险/自动化/审批/步骤/回执完整度 6 个摘要字段", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    // 6 个字段标签均渲染（带中文冒号）
    expect(screen.getByText("状态：")).toBeInTheDocument()
    expect(screen.getByText("风险：")).toBeInTheDocument()
    expect(screen.getByText("自动化：")).toBeInTheDocument()
    expect(screen.getByText("审批：")).toBeInTheDocument()
    expect(screen.getByText("步骤：")).toBeInTheDocument()
    expect(screen.getByText("回执完整度：")).toBeInTheDocument()
  })

  it("draft 状态默认摘要文案正确", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    // 状态文案出现在徽章 + 摘要字段中
    expect(
      screen.getAllByText("待确认的执行计划，未执行").length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("低风险")).toBeInTheDocument()
    expect(screen.getByText("L1 · 自动执行")).toBeInTheDocument()
    expect(screen.getByText("无需审批")).toBeInTheDocument()
    expect(screen.getByText("回执不适用")).toBeInTheDocument()
  })

  it("无 proposalDetail 时步骤显示 —", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.getByText("—")).toBeInTheDocument()
  })

  it("有 proposalDetail 时步骤显示实际数量", () => {
    const proposal = makeProposal()
    const detail = makeProposalDetail({
      steps: [makeStep(), makeStep({ stepId: "step-002" }), makeStep({ stepId: "step-003" })],
    })
    render(
      <ExecutionProposalCard proposal={proposal} proposalDetail={detail} />,
    )

    // 步骤数量为 3
    const stepLabel = screen.getByText("步骤：")
    const stepContainer = stepLabel.parentElement
    expect(stepContainer?.textContent).toContain("3")
  })
})

// ─── 严格状态文案（14 个状态） ────────────────────────────────────

describe("ExecutionProposalCard — 14 个状态文案", () => {
  it.each([
    ["draft", "待确认的执行计划，未执行"],
    ["blocked", "已阻断，未执行"],
    ["approval_required", "等待人工审批，未执行"],
    ["approved", "已获批准，等待受控发起"],
    ["queued", "已进入执行队列"],
    ["dispatching", "ORRIX Core 正在提交执行请求"],
    ["running", "ORRIX Edge 正在执行"],
    ["partial", "部分完成，需查看失败与回执"],
    ["completed", "已完成，已附执行摘要"],
    ["failed", "执行失败，可能已有部分副作用"],
    ["cancelled", "已取消，不保证已撤销既有副作用"],
    ["rollback_required", "需要受控回滚"],
    ["rolled_back", "回滚已完成，必须有真实 summary"],
    ["status_pending_confirmation", "执行状态待确认"],
  ] as const)(
    "status=%s 显示文案「%s」",
    (status, expectedLabel) => {
      const proposal = makeProposal({ status })
      render(<ExecutionProposalCard proposal={proposal} />)

      // 状态文案同时出现在状态徽章与摘要「状态：」字段
      expect(screen.getAllByText(expectedLabel).length).toBeGreaterThanOrEqual(1)
    },
  )
})

// ─── 关键状态文案禁止项 ──────────────────────────────────────────

describe("ExecutionProposalCard — 状态文案禁止项", () => {
  it("approval_required 显示「等待人工审批，未执行」", () => {
    const proposal = makeProposal({ status: "approval_required" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(
      screen.getAllByText("等待人工审批，未执行").length,
    ).toBeGreaterThanOrEqual(1)
  })

  it("approved 不显示「已执行」", () => {
    const proposal = makeProposal({ status: "approved" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("已执行")).not.toBeInTheDocument()
  })

  it("queued 不显示「已完成」", () => {
    const proposal = makeProposal({ status: "queued" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("已完成")).not.toBeInTheDocument()
  })

  it("partial 不显示「已完成」", () => {
    const proposal = makeProposal({ status: "partial" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("已完成")).not.toBeInTheDocument()
  })

  it("cancelled 不显示「已撤销」", () => {
    const proposal = makeProposal({ status: "cancelled" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("已撤销")).not.toBeInTheDocument()
  })
})

// ─── 操作按钮 ────────────────────────────────────────────────────

describe("ExecutionProposalCard — 操作按钮", () => {
  it("approved 状态显示「确认并提交 ORRIX Core」按钮", () => {
    const proposal = makeProposal({ status: "approved" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.getByText("确认并提交 ORRIX Core"),
    ).toBeInTheDocument()
  })

  it("queued 状态显示「请求取消」按钮", () => {
    const proposal = makeProposal({ status: "queued" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onRequestCancel={vi.fn()}
      />,
    )

    expect(screen.getByText("请求取消")).toBeInTheDocument()
  })

  it("running 状态显示「请求取消」按钮", () => {
    const proposal = makeProposal({ status: "running" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onRequestCancel={vi.fn()}
      />,
    )

    expect(screen.getByText("请求取消")).toBeInTheDocument()
  })

  it("completed 状态显示「请求回滚」按钮", () => {
    const proposal = makeProposal({ status: "completed" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.getByText("请求回滚")).toBeInTheDocument()
  })

  it("failed 状态显示「请求回滚」按钮", () => {
    const proposal = makeProposal({ status: "failed" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.getByText("请求回滚")).toBeInTheDocument()
  })

  it("draft 状态不显示任何执行 CTA 按钮", () => {
    const proposal = makeProposal({ status: "draft" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
    expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
    expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
  })

  it("不显示「立即执行」按钮", () => {
    const proposal = makeProposal({ status: "approved" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.queryByText("立即执行")).not.toBeInTheDocument()
  })

  it("不显示「自动批准」按钮", () => {
    const proposal = makeProposal({ status: "approved" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.queryByText("自动批准")).not.toBeInTheDocument()
  })
})

// ─── blocked 状态 ────────────────────────────────────────────────

describe("ExecutionProposalCard — blocked 状态", () => {
  it("显示阻断原因", () => {
    const proposal = makeProposal({ status: "blocked" })
    const detail = makeProposalDetail({
      status: "blocked",
      blockedReason: "策略校验失败，不允许自动执行",
    })
    render(
      <ExecutionProposalCard proposal={proposal} proposalDetail={detail} />,
    )

    // 阻断原因展示
    expect(
      screen.getByText(/阻断原因：策略校验失败，不允许自动执行/),
    ).toBeInTheDocument()
  })

  it("blocked 不显示「确认并提交 ORRIX Core」CTA", () => {
    const proposal = makeProposal({ status: "blocked" })
    const detail = makeProposalDetail({
      status: "blocked",
      blockedReason: "策略不允许",
    })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        proposalDetail={detail}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
  })

  it("blocked 不显示「请求取消」CTA", () => {
    const proposal = makeProposal({ status: "blocked" })
    const detail = makeProposalDetail({
      status: "blocked",
      blockedReason: "策略不允许",
    })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        proposalDetail={detail}
        onRequestCancel={vi.fn()}
      />,
    )

    expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
  })

  it("blocked 不显示「请求回滚」CTA", () => {
    const proposal = makeProposal({ status: "blocked" })
    const detail = makeProposalDetail({
      status: "blocked",
      blockedReason: "策略不允许",
    })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        proposalDetail={detail}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
  })
})

// ─── 回执完整度 ──────────────────────────────────────────────────

describe("ExecutionProposalCard — 回执完整度文案", () => {
  it("receiptCompleteness=none 不显示「回执完整」", () => {
    const proposal = makeProposal({ receiptCompleteness: "none" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("回执完整")).not.toBeInTheDocument()
    expect(screen.getByText("回执缺失")).toBeInTheDocument()
  })

  it("receiptCompleteness=partial 不显示「回执完整」", () => {
    const proposal = makeProposal({ receiptCompleteness: "partial" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.queryByText("回执完整")).not.toBeInTheDocument()
    expect(screen.getByText("回执部分完整")).toBeInTheDocument()
  })

  it("receiptCompleteness=complete 显示「回执完整」", () => {
    const proposal = makeProposal({ receiptCompleteness: "complete" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.getByText("回执完整")).toBeInTheDocument()
  })

  it("receiptCompleteness=pending_confirmation 显示「回执待确认」", () => {
    const proposal = makeProposal({
      receiptCompleteness: "pending_confirmation",
    })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.getByText("回执待确认")).toBeInTheDocument()
  })
})

// ─── completed 与 executionSummaryId ─────────────────────────────

describe("ExecutionProposalCard — completed 与 executionSummaryId", () => {
  it("completed 状态显示「已完成，已附执行摘要」", () => {
    const proposal = makeProposal({ status: "completed" })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(
      screen.getAllByText("已完成，已附执行摘要").length,
    ).toBeGreaterThanOrEqual(1)
  })

  it("makeProposal 支持 executionSummaryId 覆盖", () => {
    const proposal = makeProposal({
      status: "completed",
      executionSummaryId: "es-001",
    })
    expect(proposal.executionSummaryId).toBe("es-001")
    expect(proposal.status).toBe("completed")
  })

  it("completed 状态不显示「立即执行」", () => {
    const proposal = makeProposal({ status: "completed" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onRequestRollback={vi.fn()}
      />,
    )

    expect(screen.queryByText("立即执行")).not.toBeInTheDocument()
  })
})

// ─── 卡片结构 ────────────────────────────────────────────────────

describe("ExecutionProposalCard — 卡片结构", () => {
  it("卡片有 aria-label「执行提案」", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(screen.getByLabelText("执行提案")).toBeInTheDocument()
  })

  it("卡片有 data-proposal-id 属性", () => {
    const proposal = makeProposal({ proposalId: "prop-xyz-001" })
    const { container } = render(
      <ExecutionProposalCard proposal={proposal} />,
    )

    const card = container.querySelector(
      '[data-proposal-id="prop-xyz-001"]',
    )
    expect(card).not.toBeNull()
  })

  it("running 状态卡片 aria-live=polite", () => {
    const proposal = makeProposal({ status: "running" })
    const { container } = render(
      <ExecutionProposalCard proposal={proposal} />,
    )

    const card = container.querySelector(
      '[data-proposal-id="prop-test-001"]',
    )
    expect(card?.getAttribute("aria-live")).toBe("polite")
  })

  it("draft 状态卡片无 aria-live", () => {
    const proposal = makeProposal({ status: "draft" })
    const { container } = render(
      <ExecutionProposalCard proposal={proposal} />,
    )

    const card = container.querySelector(
      '[data-proposal-id="prop-test-001"]',
    )
    expect(card?.getAttribute("aria-live")).toBeNull()
  })
})

// ─── 不调用 connector API ────────────────────────────────────────

describe("ExecutionProposalCard — 不调用 connector API", () => {
  it("渲染时不调用 fetch", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("approved 状态渲染时不调用 fetch", () => {
    const proposal = makeProposal({ status: "approved" })
    render(
      <ExecutionProposalCard
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(global.fetch).not.toHaveBeenCalled()
  })
})

// ─── makeProposal 集成 ───────────────────────────────────────────

describe("ExecutionProposalCard — makeProposal 集成", () => {
  it("makeProposal 默认生成合法 projection", () => {
    const proposal = makeProposal()
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(
      screen.getAllByText("待确认的执行计划，未执行").length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("测试执行提案")).toBeInTheDocument()
  })

  it("makeProposal 支持覆盖 status 与 receiptCompleteness", () => {
    const proposal = makeProposal({
      status: "failed",
      receiptCompleteness: "partial",
    })
    render(<ExecutionProposalCard proposal={proposal} />)

    expect(
      screen.getAllByText("执行失败，可能已有部分副作用").length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("回执部分完整")).toBeInTheDocument()
  })
})
