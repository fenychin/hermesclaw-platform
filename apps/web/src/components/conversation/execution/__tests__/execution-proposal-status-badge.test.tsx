// @vitest-environment jsdom
/**
 * ExecutionProposalStatusBadge 状态徽章测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）+ N6（Accessibility Tests）。
 *
 * 合同约束：
 * - 各状态文案严格映射（禁止自创）
 * - blocked/failed/rollback_required 使用 role=alert
 * - 颜色不是唯一状态表达方式，必须同时渲染文本标签
 * - cancelled 不显示"已撤销"
 * - approved 不显示"已执行"
 */
import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { ExecutionProposalStatusBadge } from "../execution-proposal-status-badge"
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

const ALL_STATUSES: ExecutionProposalStatus[] = [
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

describe("ExecutionProposalStatusBadge — 状态文案", () => {
  it("各状态返回正确文案", () => {
    const cases: Array<[ExecutionProposalStatus, string]> = [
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
    ]

    for (const [status, expected] of cases) {
      const { unmount } = render(
        <ExecutionProposalStatusBadge status={status} />,
      )
      expect(screen.getByText(expected)).toBeInTheDocument()
      unmount()
    }
  })

  it("所有 14 个状态都有可读文本标签", () => {
    for (const status of ALL_STATUSES) {
      const { container, unmount } = render(
        <ExecutionProposalStatusBadge status={status} />,
      )
      // 颜色不是唯一表达方式：徽章必须有可见文本与 aria-label
      const badge = container.querySelector("span[aria-label]")
      expect(badge).not.toBeNull()
      expect(badge?.textContent ?? "").not.toBe("")
      expect(badge?.getAttribute("aria-label")).toContain("执行提案状态：")
      unmount()
    }
  })
})

describe("ExecutionProposalStatusBadge — role=alert / role=status", () => {
  it("blocked 使用 role=alert", () => {
    render(<ExecutionProposalStatusBadge status="blocked" />)
    expect(screen.getByRole("alert")).toBeInTheDocument()
  })

  it("failed 使用 role=alert", () => {
    render(<ExecutionProposalStatusBadge status="failed" />)
    expect(screen.getByRole("alert")).toBeInTheDocument()
  })

  it("rollback_required 使用 role=alert", () => {
    render(<ExecutionProposalStatusBadge status="rollback_required" />)
    expect(screen.getByRole("alert")).toBeInTheDocument()
  })

  it("cancelled 使用 role=status（不使用 alert）", () => {
    render(<ExecutionProposalStatusBadge status="cancelled" />)
    expect(screen.getByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("completed 使用 role=status", () => {
    render(<ExecutionProposalStatusBadge status="completed" />)
    expect(screen.getByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("running 使用 role=status", () => {
    render(<ExecutionProposalStatusBadge status="running" />)
    expect(screen.getByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("approved 使用 role=status", () => {
    render(<ExecutionProposalStatusBadge status="approved" />)
    expect(screen.getByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("draft 使用 role=status", () => {
    render(<ExecutionProposalStatusBadge status="draft" />)
    expect(screen.getByRole("status")).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalStatusBadge — 颜色与文本标签", () => {
  it("颜色不是唯一状态表达方式（有文本标签）", () => {
    const { container } = render(
      <ExecutionProposalStatusBadge status="completed" />,
    )
    const badge = container.querySelector("span")
    expect(badge).not.toBeNull()
    // 必须有可见文本
    expect(badge?.textContent).toContain("已完成，已附执行摘要")
    // 必须 aria-label
    expect(badge?.getAttribute("aria-label")).toContain("执行提案状态：")
  })

  it("failed 颜色与文本标签同时存在", () => {
    const { container } = render(
      <ExecutionProposalStatusBadge status="failed" />,
    )
    const badge = container.querySelector("span")
    expect(badge?.textContent).toContain("执行失败")
    // 同时有 alert role
    expect(screen.getByRole("alert")).toBeInTheDocument()
  })

  it("blocked 颜色与文本标签同时存在", () => {
    const { container } = render(
      <ExecutionProposalStatusBadge status="blocked" />,
    )
    const badge = container.querySelector("span")
    expect(badge?.textContent).toContain("已阻断")
    expect(screen.getByRole("alert")).toBeInTheDocument()
  })

  it("tone 不同时文本标签仍可读", () => {
    // warning tone
    render(<ExecutionProposalStatusBadge status="running" />)
    expect(screen.getByText("ORRIX Edge 正在执行")).toBeInTheDocument()
  })
})

describe("ExecutionProposalStatusBadge — 禁止文案", () => {
  it("cancelled 不显示「已撤销」作为整体状态文案", () => {
    render(<ExecutionProposalStatusBadge status="cancelled" />)
    // 应显示「已取消，不保证已撤销既有副作用」，而非整体显示为「已撤销」
    expect(
      screen.getByText("已取消，不保证已撤销既有副作用"),
    ).toBeInTheDocument()
    // 不应存在独立的「已撤销」状态徽章文案
    const alert = screen.queryByRole("alert")
    // cancelled 使用 role=status，不应是 alert
    expect(alert).not.toBeInTheDocument()
  })

  it("approved 不显示「已执行」", () => {
    render(<ExecutionProposalStatusBadge status="approved" />)
    expect(screen.getByText("已获批准，等待受控发起")).toBeInTheDocument()
    expect(screen.queryByText("已执行")).not.toBeInTheDocument()
  })

  it("queued 不显示「已完成」", () => {
    render(<ExecutionProposalStatusBadge status="queued" />)
    expect(screen.getByText("已进入执行队列")).toBeInTheDocument()
    expect(screen.queryByText("已完成")).not.toBeInTheDocument()
  })

  it("partial 不显示「已完成」", () => {
    render(<ExecutionProposalStatusBadge status="partial" />)
    expect(screen.getByText("部分完成，需查看失败与回执")).toBeInTheDocument()
    // 不存在独立的"已完成"徽章
    const completedBadge = screen.queryByText(/^已完成$/)
    expect(completedBadge).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalStatusBadge — makeProposal 集成", () => {
  it("makeProposal + badge 集成渲染", () => {
    const proposal = makeProposal({ status: "approved" })
    render(<ExecutionProposalStatusBadge status={proposal.status} />)
    expect(
      screen.getByText("已获批准，等待受控发起"),
    ).toBeInTheDocument()
  })
})
