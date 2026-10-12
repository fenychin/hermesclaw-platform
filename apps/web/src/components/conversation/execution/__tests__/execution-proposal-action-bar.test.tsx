// @vitest-environment jsdom
/**
 * ExecutionProposalActionBar 操作按钮栏测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）。
 *
 * 合同约束：
 * - approved 状态显示"确认并提交 ORRIX Core"
 * - queued/dispatching/running 状态显示"请求取消"
 * - completed/partial/failed/rollback_required 状态显示"请求回滚"
 * - draft/blocked 状态不显示任何操作按钮
 * - 禁止显示"立即执行"或"自动批准"
 * - 所有按钮均有 aria-label
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { ExecutionProposalActionBar } from "../execution-proposal-action-bar"
import type {
  ExecutionProposalStatus,
  ExecutionProposalProjection,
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

describe("ExecutionProposalActionBar — approved 状态", () => {
  it("approved 状态显示「确认并提交 ORRIX Core」按钮", () => {
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(
      screen.getByText("确认并提交 ORRIX Core"),
    ).toBeInTheDocument()
  })

  it("approved 状态点击按钮调用 onConfirmDispatch", () => {
    const onConfirmDispatch = vi.fn()
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={onConfirmDispatch}
      />,
    )
    fireEvent.click(screen.getByText("确认并提交 ORRIX Core"))
    expect(onConfirmDispatch).toHaveBeenCalledOnce()
  })

  it("approved 状态无 onConfirmDispatch 时不显示按钮", () => {
    render(<ExecutionProposalActionBar status="approved" />)
    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalActionBar — 取消按钮", () => {
  it.each([
    ["queued"],
    ["dispatching"],
    ["running"],
  ] as ExecutionProposalStatus[])(
    "%s 状态显示「请求取消」按钮",
    (status) => {
      render(
        <ExecutionProposalActionBar
          status={status}
          onRequestCancel={vi.fn()}
        />,
      )
      expect(screen.getByText("请求取消")).toBeInTheDocument()
    },
  )

  it("running 状态点击按钮调用 onRequestCancel", () => {
    const onRequestCancel = vi.fn()
    render(
      <ExecutionProposalActionBar
        status="running"
        onRequestCancel={onRequestCancel}
      />,
    )
    fireEvent.click(screen.getByText("请求取消"))
    expect(onRequestCancel).toHaveBeenCalledOnce()
  })

  it("queued 状态无 onRequestCancel 时不显示按钮", () => {
    render(<ExecutionProposalActionBar status="queued" />)
    expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalActionBar — 回滚按钮", () => {
  it.each([
    ["completed"],
    ["partial"],
    ["failed"],
    ["rollback_required"],
  ] as ExecutionProposalStatus[])(
    "%s 状态显示「请求回滚」按钮",
    (status) => {
      render(
        <ExecutionProposalActionBar
          status={status}
          onRequestRollback={vi.fn()}
        />,
      )
      expect(screen.getByText("请求回滚")).toBeInTheDocument()
    },
  )

  it("failed 状态点击按钮调用 onRequestRollback", () => {
    const onRequestRollback = vi.fn()
    render(
      <ExecutionProposalActionBar
        status="failed"
        onRequestRollback={onRequestRollback}
      />,
    )
    fireEvent.click(screen.getByText("请求回滚"))
    expect(onRequestRollback).toHaveBeenCalledOnce()
  })

  it("completed 状态无 onRequestRollback 时不显示按钮", () => {
    render(<ExecutionProposalActionBar status="completed" />)
    expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalActionBar — 不显示操作按钮的状态", () => {
  it.each([
    ["draft"],
    ["blocked"],
  ] as ExecutionProposalStatus[])(
    "%s 状态不显示任何操作按钮",
    (status) => {
      const { container } = render(
        <ExecutionProposalActionBar
          status={status}
          onConfirmDispatch={vi.fn()}
          onRequestCancel={vi.fn()}
          onRequestRollback={vi.fn()}
        />,
      )
      // toolbar 容器不应被渲染
      expect(container.querySelector('[role="toolbar"]')).toBeNull()
      // 不显示任何已知按钮
      expect(
        screen.queryByText("确认并提交 ORRIX Core"),
      ).not.toBeInTheDocument()
      expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
      expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
    },
  )

  it("rolled_back 状态不显示任何操作按钮", () => {
    const { container } = render(
      <ExecutionProposalActionBar
        status="rolled_back"
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )
    expect(container.querySelector('[role="toolbar"]')).toBeNull()
  })

  it("approval_required 状态不显示任何操作按钮", () => {
    const { container } = render(
      <ExecutionProposalActionBar
        status="approval_required"
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )
    expect(container.querySelector('[role="toolbar"]')).toBeNull()
  })

  it("cancelled 状态不显示任何操作按钮", () => {
    const { container } = render(
      <ExecutionProposalActionBar
        status="cancelled"
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )
    expect(container.querySelector('[role="toolbar"]')).toBeNull()
  })

  it("status_pending_confirmation 状态不显示任何操作按钮", () => {
    const { container } = render(
      <ExecutionProposalActionBar
        status="status_pending_confirmation"
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )
    expect(container.querySelector('[role="toolbar"]')).toBeNull()
  })
})

describe("ExecutionProposalActionBar — 禁止文案", () => {
  it("不显示「立即执行」按钮（approved 状态）", () => {
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(screen.queryByText("立即执行")).not.toBeInTheDocument()
  })

  it("不显示「自动批准」按钮（approved 状态）", () => {
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(screen.queryByText("自动批准")).not.toBeInTheDocument()
  })

  it("不显示「立即执行」按钮（任意状态）", () => {
    const statuses: ExecutionProposalStatus[] = [
      "draft",
      "blocked",
      "approval_required",
      "approved",
      "queued",
      "dispatching",
      "running",
      "partial",
      "completed",
      "failed",
      "cancelled",
      "rollback_required",
      "rolled_back",
      "status_pending_confirmation",
    ]
    for (const status of statuses) {
      const { unmount } = render(
        <ExecutionProposalActionBar
          status={status}
          onConfirmDispatch={vi.fn()}
          onRequestCancel={vi.fn()}
          onRequestRollback={vi.fn()}
        />,
      )
      expect(screen.queryByText("立即执行")).not.toBeInTheDocument()
      expect(screen.queryByText("自动批准")).not.toBeInTheDocument()
      unmount()
    }
  })
})

describe("ExecutionProposalActionBar — aria-label", () => {
  it("approved 按钮 aria-label 包含「确认并提交 ORRIX Core」", () => {
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={vi.fn()}
      />,
    )
    const btn = screen.getByText("确认并提交 ORRIX Core").closest("button")
    expect(btn?.getAttribute("aria-label")).toContain("确认并提交 ORRIX Core")
  })

  it("cancel 按钮 aria-label 包含「请求取消」", () => {
    render(
      <ExecutionProposalActionBar
        status="running"
        onRequestCancel={vi.fn()}
      />,
    )
    const btn = screen.getByText("请求取消").closest("button")
    expect(btn?.getAttribute("aria-label")).toContain("请求取消执行")
  })

  it("rollback 按钮 aria-label 包含「请求受控回滚」", () => {
    render(
      <ExecutionProposalActionBar
        status="failed"
        onRequestRollback={vi.fn()}
      />,
    )
    const btn = screen.getByText("请求回滚").closest("button")
    expect(btn?.getAttribute("aria-label")).toContain("请求受控回滚")
  })

  it("toolbar 有 aria-label", () => {
    render(
      <ExecutionProposalActionBar
        status="approved"
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(screen.getByRole("toolbar")).toBeInTheDocument()
    expect(screen.getByRole("toolbar").getAttribute("aria-label")).toBe(
      "执行提案操作",
    )
  })
})

describe("ExecutionProposalActionBar — makeProposal 集成", () => {
  it("makeProposal(approved) + ActionBar 渲染提交按钮", () => {
    const proposal = makeProposal({ status: "approved" })
    render(
      <ExecutionProposalActionBar
        status={proposal.status}
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(
      screen.getByText("确认并提交 ORRIX Core"),
    ).toBeInTheDocument()
  })

  it("makeProposal(blocked) + ActionBar 不渲染按钮", () => {
    const proposal = makeProposal({ status: "blocked" })
    const { container } = render(
      <ExecutionProposalActionBar
        status={proposal.status}
        onConfirmDispatch={vi.fn()}
      />,
    )
    expect(container.querySelector('[role="toolbar"]')).toBeNull()
  })
})
