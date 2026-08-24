// @vitest-environment jsdom
/**
 * ExecutionProposalConfirmDialog 确认弹窗测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）+ N6（Accessibility Tests）。
 *
 * 合同约束：
 * - 必须展示：执行内容、步骤数、风险等级、自动化等级、审批状态、
 *   外部动作数量、不可逆动作数量、"执行过程中将产生可追踪回执"
 * - 确认按钮文案只能是"确认并提交 ORRIX Core"
 * - 不得写"立即执行"或"保证完成"
 * - 支持 Escape 关闭、focus trap（由 Dialog 组件提供）
 * - 禁止：暗示提交即完成、提交即成功
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { ExecutionProposalConfirmDialog } from "../execution-proposal-confirm-dialog"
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

// ─── 辅助函数：构造合法 ExecutionProposal（用于弹窗） ──────────────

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

describe("ExecutionProposalConfirmDialog — 必备字段展示", () => {
  it("显示执行内容（标题与意图摘要）", () => {
    const proposal = makeProposalDetail({
      title: "发送报价邮件",
      userIntentSummary: "用户希望发送报价邮件给客户",
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("执行内容")).toBeInTheDocument()
    expect(screen.getByText("发送报价邮件")).toBeInTheDocument()
    expect(
      screen.getByText("用户希望发送报价邮件给客户"),
    ).toBeInTheDocument()
  })

  it("显示步骤数", () => {
    const proposal = makeProposalDetail({
      steps: [makeStep({ stepId: "s1" }), makeStep({ stepId: "s2" }), makeStep({ stepId: "s3" })],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("步骤数")).toBeInTheDocument()
    expect(screen.getByText("3")).toBeInTheDocument()
  })

  it("显示风险等级", () => {
    const proposal = makeProposalDetail({ riskLevel: "high" })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("风险等级")).toBeInTheDocument()
    expect(screen.getByText("高风险")).toBeInTheDocument()
  })

  it("显示自动化等级", () => {
    const proposal = makeProposalDetail({ automationLevel: "L3" })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("自动化等级")).toBeInTheDocument()
    expect(screen.getByText("L3 · 需人工审批")).toBeInTheDocument()
  })

  it("显示审批状态", () => {
    const proposal = makeProposalDetail({ approvalStatus: "approved" })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("审批状态")).toBeInTheDocument()
    expect(screen.getByText("已获批准")).toBeInTheDocument()
  })

  it("显示外部动作数量", () => {
    const proposal = makeProposalDetail({
      steps: [
        makeStep({ stepId: "s1", isExternalAction: true }),
        makeStep({ stepId: "s2", isExternalAction: true }),
        makeStep({ stepId: "s3", isExternalAction: false }),
      ],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("外部动作")).toBeInTheDocument()
    expect(screen.getByText("2 个")).toBeInTheDocument()
  })

  it("显示不可逆动作数量", () => {
    const proposal = makeProposalDetail({
      steps: [
        makeStep({
          stepId: "s1",
          isIrreversible: true,
          compensationStrategy: "not_applicable",
        }),
        makeStep({
          stepId: "s2",
          isIrreversible: false,
          compensationStrategy: "manual",
        }),
      ],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("不可逆动作")).toBeInTheDocument()
    expect(screen.getByText("1 个")).toBeInTheDocument()
  })

  it("0 个外部动作时也显示数量", () => {
    const proposal = makeProposalDetail({
      steps: [makeStep({ isExternalAction: false })],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    // 外部动作数量为 0 时仍显示「0 个」
    const externalLabel = screen.getByText("外部动作")
    const externalItem = externalLabel.parentElement
    expect(externalItem?.textContent).toContain("0 个")
  })
})

describe("ExecutionProposalConfirmDialog — 回执提示", () => {
  it("显示「执行过程中将产生可追踪回执」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    // 文案出现在 DialogDescription 与回执提示中
    const matches = screen.getAllByText(/执行过程中将产生可追踪回执/)
    expect(matches.length).toBeGreaterThanOrEqual(1)
  })

  it("回执提示包含审计与对账说明", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.getByText(/可用于审计与对账/),
    ).toBeInTheDocument()
  })
})

describe("ExecutionProposalConfirmDialog — 按钮文案", () => {
  it("确认按钮文案是「确认并提交 ORRIX Core」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    // 标题与按钮文案都是「确认并提交 ORRIX Core」
    const matches = screen.getAllByText("确认并提交 ORRIX Core")
    expect(matches.length).toBeGreaterThanOrEqual(2)
  })

  it("确认按钮 aria-label 包含「确认并提交 ORRIX Core」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    // 找到带 aria-label 的按钮
    const btn = screen.getByLabelText(
      "确认并提交 ORRIX Core 受控发起执行",
    )
    expect(btn).toBeInTheDocument()
  })

  it("取消按钮文案是「再想想」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("再想想")).toBeInTheDocument()
  })
})

describe("ExecutionProposalConfirmDialog — 禁止文案", () => {
  it("不包含「立即执行」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.queryByText("立即执行")).not.toBeInTheDocument()
  })

  it("不包含「保证完成」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.queryByText("保证完成")).not.toBeInTheDocument()
  })

  it("不包含「自动批准」", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.queryByText("自动批准")).not.toBeInTheDocument()
  })

  it("不暗示提交即成功（不包含「执行成功」字样）", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.queryByText("执行成功")).not.toBeInTheDocument()
    expect(screen.queryByText("提交即成功")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalConfirmDialog — 交互行为", () => {
  it("点击确认按钮调用 onConfirmDispatch 并关闭弹窗", () => {
    const onConfirmDispatch = vi.fn()
    const onOpenChange = vi.fn()
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        proposal={proposal}
        onConfirmDispatch={onConfirmDispatch}
      />,
    )

    // 用 aria-label 找到确认按钮，避免与 DialogTitle 冲突
    const confirmBtn = screen.getByLabelText(
      "确认并提交 ORRIX Core 受控发起执行",
    )
    fireEvent.click(confirmBtn)

    expect(onConfirmDispatch).toHaveBeenCalledOnce()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("点击「再想想」按钮关闭弹窗但不调用 onConfirmDispatch", () => {
    const onConfirmDispatch = vi.fn()
    const onOpenChange = vi.fn()
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        proposal={proposal}
        onConfirmDispatch={onConfirmDispatch}
      />,
    )

    fireEvent.click(screen.getByText("再想想"))

    expect(onConfirmDispatch).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("open=false 时不渲染弹窗内容", () => {
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={false}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.queryByText("执行内容")).not.toBeInTheDocument()
    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
  })

  it("支持 Escape 关闭弹窗", async () => {
    const onOpenChange = vi.fn()
    const proposal = makeProposalDetail()
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    // 弹窗内容应可见
    expect(screen.getByText("执行内容")).toBeInTheDocument()

    // 模拟 Escape 键
    fireEvent.keyDown(document, { key: "Escape" })

    // Base UI Dialog 应通过 onOpenChange(false, ...) 关闭
    // 第二个参数是 Base UI 的事件详情对象，只校验第一个参数为 false
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalled()
      const firstCallArgs = onOpenChange.mock.calls[0]
      expect(firstCallArgs[0]).toBe(false)
    })
  })
})

describe("ExecutionProposalConfirmDialog — 外部/不可逆提示", () => {
  it("有外部动作时显示「包含产生外部副作用的动作」", () => {
    const proposal = makeProposalDetail({
      steps: [makeStep({ isExternalAction: true })],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.getByText("包含产生外部副作用的动作"),
    ).toBeInTheDocument()
  })

  it("无外部动作时不显示外部副作用提示", () => {
    const proposal = makeProposalDetail({
      steps: [makeStep({ isExternalAction: false })],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.queryByText("包含产生外部副作用的动作"),
    ).not.toBeInTheDocument()
  })

  it("有不可逆动作时显示「包含不可逆动作，已要求人工审批」", () => {
    const proposal = makeProposalDetail({
      steps: [
        makeStep({
          isIrreversible: true,
          compensationStrategy: "not_applicable",
        }),
      ],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.getByText("包含不可逆动作，已要求人工审批"),
    ).toBeInTheDocument()
  })

  it("无不可逆动作时不显示不可逆提示", () => {
    const proposal = makeProposalDetail({
      steps: [makeStep({ isIrreversible: false })],
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(
      screen.queryByText("包含不可逆动作，已要求人工审批"),
    ).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalConfirmDialog — makeProposal 集成", () => {
  it("makeProposal 集成：通过 projection 触发弹窗", () => {
    // makeProposal 默认是 draft 状态，但弹窗本身只接受 ExecutionProposal
    // 这里测试 makeProposal 辅助函数仍能构造合法 projection
    const projection = makeProposal({ status: "approved" })
    expect(projection.status).toBe("approved")

    const proposal = makeProposalDetail({
      proposalId: projection.proposalId,
      status: projection.status,
    })
    render(
      <ExecutionProposalConfirmDialog
        open={true}
        onOpenChange={vi.fn()}
        proposal={proposal}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(screen.getByText("执行内容")).toBeInTheDocument()
  })
})
