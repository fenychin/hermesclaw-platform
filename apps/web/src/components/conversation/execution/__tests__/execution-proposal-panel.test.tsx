// @vitest-environment jsdom
/**
 * ExecutionProposalPanel 主容器组件测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）+ N5（Security Tests）。
 *
 * 合同约束：
 * - explain-only answer（proposals 为空数组）不渲染任何内容
 * - 有 proposals 时渲染对应数量的卡片
 * - 同 proposalId 的更新替换卡片（不重复插入）
 * - 不调用 connector API / OpenClaw API
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen } from "@testing-library/react"
import { ExecutionProposalPanel } from "../execution-proposal-panel"
import type { ExecutionProposalProjection } from "@orrix/agent-os/event-contracts"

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

describe("ExecutionProposalPanel — explain-only answer", () => {
  it("proposals 为空数组时不渲染任何内容", () => {
    const { container } = render(
      <ExecutionProposalPanel proposals={[]} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it("proposals 为 undefined 时也不渲染任何内容", () => {
    const { container } = render(
      <ExecutionProposalPanel proposals={undefined as unknown as ExecutionProposalProjection[]} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it("空 proposals 不显示「执行提案」标题", () => {
    render(<ExecutionProposalPanel proposals={[]} />)
    expect(screen.queryByText("执行提案")).not.toBeInTheDocument()
    expect(screen.queryByText("执行提案列表")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalPanel — 渲染卡片", () => {
  it("单个 proposal 渲染一张卡片", () => {
    const proposals = [makeProposal({ proposalId: "prop-001" })]
    render(<ExecutionProposalPanel proposals={proposals} />)

    // 卡片标题为"执行提案"，每个卡片都会渲染该标题
    expect(screen.getAllByText("执行提案").length).toBe(1)
    expect(screen.getByText("测试执行提案")).toBeInTheDocument()
  })

  it("多个 proposals 渲染对应数量的卡片", () => {
    const proposals = [
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
      makeProposal({ proposalId: "prop-002", title: "提案二" }),
      makeProposal({ proposalId: "prop-003", title: "提案三" }),
    ]
    render(<ExecutionProposalPanel proposals={proposals} />)

    expect(screen.getByText("提案一")).toBeInTheDocument()
    expect(screen.getByText("提案二")).toBeInTheDocument()
    expect(screen.getByText("提案三")).toBeInTheDocument()
    // 每张卡片都有"执行提案"标题
    expect(screen.getAllByText("执行提案").length).toBe(3)
  })

  it("proposals 数量等于 20 时全部渲染", () => {
    const proposals = Array.from({ length: 20 }, (_, i) =>
      makeProposal({
        proposalId: `prop-${String(i + 1).padStart(3, "0")}`,
        title: `提案 ${i + 1}`,
      }),
    )
    render(<ExecutionProposalPanel proposals={proposals} />)

    // 20 张卡片
    expect(screen.getAllByText("执行提案").length).toBe(20)
    expect(screen.getByText("提案 1")).toBeInTheDocument()
    expect(screen.getByText("提案 20")).toBeInTheDocument()
  })
})

describe("ExecutionProposalPanel — 同 proposalId 更新替换卡片", () => {
  it("同 proposalId 的更新替换卡片（不重复插入）", () => {
    const initial = [makeProposal({ proposalId: "prop-001", status: "draft" })]
    const { rerender } = render(
      <ExecutionProposalPanel proposals={initial} />,
    )

    // 初始只有一张卡片，状态为 draft
    // 「待确认的执行计划，未执行」会同时出现在状态徽章与摘要「状态：」字段，
    // 因此使用 getAllByText 校验存在性
    expect(screen.getAllByText("执行提案").length).toBe(1)
    expect(
      screen.getAllByText("待确认的执行计划，未执行").length,
    ).toBeGreaterThanOrEqual(1)

    // 更新为 approved 状态
    const updated = [
      makeProposal({ proposalId: "prop-001", status: "approved" }),
    ]
    rerender(<ExecutionProposalPanel proposals={updated} />)

    // 仍只有一张卡片
    expect(screen.getAllByText("执行提案").length).toBe(1)
    // 状态已更新为 approved（徽章 + 摘要均显示该文案）
    expect(
      screen.getAllByText("已获批准，等待受控发起").length,
    ).toBeGreaterThanOrEqual(1)
    // draft 状态文案不再出现
    expect(
      screen.queryAllByText("待确认的执行计划，未执行").length,
    ).toBe(0)
  })

  it("不同 proposalId 的更新追加新卡片", () => {
    const initial = [
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
    ]
    const { rerender } = render(
      <ExecutionProposalPanel proposals={initial} />,
    )

    expect(screen.getAllByText("执行提案").length).toBe(1)

    // 追加新提案
    const updated = [
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
      makeProposal({ proposalId: "prop-002", title: "提案二" }),
    ]
    rerender(<ExecutionProposalPanel proposals={updated} />)

    expect(screen.getAllByText("执行提案").length).toBe(2)
    expect(screen.getByText("提案一")).toBeInTheDocument()
    expect(screen.getByText("提案二")).toBeInTheDocument()
  })

  it("移除已存在的 proposalId 后该卡片消失", () => {
    const initial = [
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
      makeProposal({ proposalId: "prop-002", title: "提案二" }),
    ]
    const { rerender } = render(
      <ExecutionProposalPanel proposals={initial} />,
    )

    expect(screen.getAllByText("执行提案").length).toBe(2)

    // 移除第二张
    const updated = [
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
    ]
    rerender(<ExecutionProposalPanel proposals={updated} />)

    expect(screen.getAllByText("执行提案").length).toBe(1)
    expect(screen.queryByText("提案二")).not.toBeInTheDocument()
  })
})

describe("ExecutionProposalPanel — 不调用 connector API", () => {
  it("渲染时不调用 fetch", () => {
    const proposals = [makeProposal({ proposalId: "prop-001" })]
    render(<ExecutionProposalPanel proposals={proposals} />)

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("多个 proposals 渲染时不调用 fetch", () => {
    const proposals = [
      makeProposal({ proposalId: "prop-001" }),
      makeProposal({ proposalId: "prop-002" }),
    ]
    render(<ExecutionProposalPanel proposals={proposals} />)

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("approved 状态 proposal 不触发 fetch", () => {
    const proposals = [
      makeProposal({ proposalId: "prop-001", status: "approved" }),
    ]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onConfirmDispatch={vi.fn()}
      />,
    )

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it("运行中状态 proposal 不触发 fetch", () => {
    const proposals = [
      makeProposal({ proposalId: "prop-001", status: "running" }),
    ]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onRequestCancel={vi.fn()}
      />,
    )

    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe("ExecutionProposalPanel — 容器结构", () => {
  it("容器有 aria-label「执行提案列表」", () => {
    const proposals = [makeProposal({ proposalId: "prop-001" })]
    render(<ExecutionProposalPanel proposals={proposals} />)

    expect(screen.getByLabelText("执行提案列表")).toBeInTheDocument()
  })

  it("每张卡片可被 data-proposal-id 定位", () => {
    const proposals = [
      makeProposal({ proposalId: "prop-aaa-001" }),
      makeProposal({ proposalId: "prop-bbb-002" }),
    ]
    const { container } = render(
      <ExecutionProposalPanel proposals={proposals} />,
    )

    const card1 = container.querySelector(
      '[data-proposal-id="prop-aaa-001"]',
    )
    const card2 = container.querySelector(
      '[data-proposal-id="prop-bbb-002"]',
    )
    expect(card1).not.toBeNull()
    expect(card2).not.toBeNull()
  })
})

describe("ExecutionProposalPanel — 回调透传", () => {
  it("onConfirmDispatch 回调透传到卡片", () => {
    const onConfirmDispatch = vi.fn()
    const proposals = [
      makeProposal({ proposalId: "prop-001", status: "approved" }),
    ]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onConfirmDispatch={onConfirmDispatch}
      />,
    )

    // approved 状态的卡片应显示提交按钮
    expect(
      screen.getByText("确认并提交 ORRIX Core"),
    ).toBeInTheDocument()
  })

  it("onRequestCancel 回调透传到卡片", () => {
    const onRequestCancel = vi.fn()
    const proposals = [
      makeProposal({ proposalId: "prop-001", status: "running" }),
    ]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onRequestCancel={onRequestCancel}
      />,
    )

    // running 状态的卡片应显示取消按钮
    expect(screen.getByText("请求取消")).toBeInTheDocument()
  })

  it("onRequestRollback 回调透传到卡片", () => {
    const onRequestRollback = vi.fn()
    const proposals = [
      makeProposal({ proposalId: "prop-001", status: "failed" }),
    ]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onRequestRollback={onRequestRollback}
      />,
    )

    // failed 状态的卡片应显示回滚按钮
    expect(screen.getByText("请求回滚")).toBeInTheDocument()
  })
})

describe("ExecutionProposalPanel — makeProposal 集成", () => {
  it("makeProposal 默认 draft 状态在 panel 中不显示执行 CTA", () => {
    const proposals = [makeProposal()]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )

    // draft 状态不显示任何操作按钮
    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
    expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
    expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
  })

  it("makeProposal blocked 状态在 panel 中不显示执行 CTA", () => {
    const proposals = [makeProposal({ status: "blocked" })]
    render(
      <ExecutionProposalPanel
        proposals={proposals}
        onConfirmDispatch={vi.fn()}
        onRequestCancel={vi.fn()}
        onRequestRollback={vi.fn()}
      />,
    )

    // blocked 状态不显示任何操作按钮
    expect(
      screen.queryByText("确认并提交 ORRIX Core"),
    ).not.toBeInTheDocument()
    expect(screen.queryByText("请求取消")).not.toBeInTheDocument()
    expect(screen.queryByText("请求回滚")).not.toBeInTheDocument()
  })
})
