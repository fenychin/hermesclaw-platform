// @vitest-environment jsdom
/**
 * AnswerMessageCard × ExecutionProposalPanel 回归测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 验证 AnswerMessageCard 接入 ExecutionProposalPanel 后不回归：
 * - 无 execution 的 answer 不渲染 ExecutionProposalPanel
 * - 有 execution.proposals 的 answer 渲染 ExecutionProposalPanel
 * - onConfirmDispatch 回调正确传递
 * - 保留所有原有区块（header/summary/sections/tables/evidence/quality/governance/action bar）
 * - legacy 路径不回归（不双发请求、不重复渲染 panel）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import React from "react"
import { AnswerMessageCard } from "../answer-message-card"
import {
  ANSWER_COMPOSITION_VERSION,
  type AnswerViewModel,
  type ExecutionProposalProjection,
} from "@orrix/agent-os/event-contracts"

// Mock next/dynamic to resolve the import and render synchronously in jsdom
vi.mock("next/dynamic", () => ({
  default: (importFn: () => Promise<any>, _options?: any) => {
    const DynamicComponent = (props: any) => {
      const [Comp, setComp] = React.useState<React.ComponentType<any> | null>(null)
      React.useEffect(() => {
        importFn().then((mod: any) => {
          setComp(() => mod.default ?? mod)
        })
      }, [])
      return Comp ? React.createElement(Comp, props) : null
    }
    return DynamicComponent
  },
}))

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

// ─── 测试 ─────────────────────────────────────────────────────────

describe("AnswerMessageCard × ExecutionProposalPanel 回归测试", () => {
  beforeEach(() => {
    if (!("clipboard" in navigator)) {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
        writable: true,
        configurable: true,
      })
    }
  })

  it("无 execution 的 answer 不渲染 ExecutionProposalPanel", () => {
    const answer = makeAnswer()
    render(<AnswerMessageCard answer={answer} />)

    // ExecutionProposalCard 渲染 proposal.title；无 execution 时不应出现
    expect(screen.queryByText("测试执行提案")).not.toBeInTheDocument()
    expect(screen.queryByText("确认并提交 ORRIX Core")).not.toBeInTheDocument()
  })

  it("有 execution.proposals 的 answer 渲染 ExecutionProposalPanel", () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    render(
      <AnswerMessageCard answer={answer} onConfirmDispatch={vi.fn()} />,
    )

    // proposal 标题出现在卡片中
    expect(screen.getByText("测试执行提案")).toBeInTheDocument()
    // approved 状态下应显示 dispatch 按钮
    expect(screen.getByText("确认并提交 ORRIX Core")).toBeInTheDocument()
  })

  it("onConfirmDispatch 回调正确传递 proposalId", () => {
    const onConfirmDispatch = vi.fn()
    const answer = makeAnswerWithExecution([makeProposal()])
    render(
      <AnswerMessageCard
        answer={answer}
        onConfirmDispatch={onConfirmDispatch}
      />,
    )

    const btn = screen.getByText("确认并提交 ORRIX Core")
    fireEvent.click(btn)

    expect(onConfirmDispatch).toHaveBeenCalledExactlyOnceWith("prop-test-001")
  })

  it("保留所有原有区块（header/summary/sections/tables/evidence/quality/governance/action bar）", async () => {
    const answer = makeAnswerWithExecution([makeProposal()])
    render(<AnswerMessageCard answer={answer} />)

    // header
    expect(screen.getByText("测试回答标题")).toBeInTheDocument()
    // summary 通过 MarkdownRenderer 异步加载（含执行面板时渲染更重，需更长超时）
    expect(
      await screen.findByText("这是执行摘要。", {}, { timeout: 5000 }),
    ).toBeInTheDocument()
    // section heading
    expect(screen.getByText("主要章节")).toBeInTheDocument()
    // section body（MarkdownRenderer 异步加载，含执行面板时渲染更重，需更长超时）
    expect(
      await screen.findByText("这是正文内容。", {}, { timeout: 5000 }),
    ).toBeInTheDocument()
    // governance 五字段（回执完整度同时出现在治理栏与提案卡片，使用 getAllByText）
    expect(screen.getByText(/自动化等级/)).toBeInTheDocument()
    expect(screen.getByText(/风险等级/)).toBeInTheDocument()
    expect(screen.getByText(/审批状态/)).toBeInTheDocument()
    expect(screen.getByText(/事件流/)).toBeInTheDocument()
    expect(screen.getAllByText(/回执完整度/).length).toBeGreaterThan(0)
    // evidence 空状态文案
    expect(
      screen.getByText("本回答未使用外部执行证据"),
    ).toBeInTheDocument()
    // quality / governance 实际值
    expect(screen.getByText("L1 · 自动执行")).toBeInTheDocument()
    expect(screen.getByText("低风险")).toBeInTheDocument()
    expect(screen.getByText("无需审批")).toBeInTheDocument()
    // action bar（复制按钮）
    expect(screen.getByText("复制")).toBeInTheDocument()
    // 执行提案区块同时存在
    expect(screen.getByText("测试执行提案")).toBeInTheDocument()
  })

  it("legacy 路径不回归（不双发请求、不重复渲染 panel）", () => {
    const fetchSpy = vi.spyOn(global, "fetch")
    const answer = makeAnswerWithExecution([makeProposal()])
    const { container } = render(<AnswerMessageCard answer={answer} />)

    // AnswerMessageCard 是纯投影组件，渲染时不应发起任何 API 请求
    expect(fetchSpy).not.toHaveBeenCalled()

    // 执行提案列表容器只出现一次（aria-label="执行提案列表"）
    const panels = container.querySelectorAll(
      '[aria-label="执行提案列表"]',
    )
    expect(panels).toHaveLength(1)

    // proposal 卡片只出现一次（按 data-proposal-id）
    const cards = container.querySelectorAll(
      '[data-proposal-id="prop-test-001"]',
    )
    expect(cards).toHaveLength(1)

    fetchSpy.mockRestore()
  })

  it("多个 proposals 各渲染一张卡片，不互相覆盖", () => {
    const answer = makeAnswerWithExecution([
      makeProposal({ proposalId: "prop-001", title: "提案一" }),
      makeProposal({
        proposalId: "prop-002",
        title: "提案二",
        status: "running",
      }),
    ])
    const { container } = render(
      <AnswerMessageCard
        answer={answer}
        onConfirmDispatch={vi.fn()}
        onRequestProposalCancel={vi.fn()}
      />,
    )

    expect(screen.getByText("提案一")).toBeInTheDocument()
    expect(screen.getByText("提案二")).toBeInTheDocument()
    // 两张卡片
    expect(
      container.querySelectorAll('[data-proposal-id="prop-001"]'),
    ).toHaveLength(1)
    expect(
      container.querySelectorAll('[data-proposal-id="prop-002"]'),
    ).toHaveLength(1)
    // running 状态显示"请求取消"而非"确认并提交"
    expect(screen.getByText("请求取消")).toBeInTheDocument()
  })
})
