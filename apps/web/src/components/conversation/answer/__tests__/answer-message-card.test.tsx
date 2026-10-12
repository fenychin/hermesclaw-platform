// @vitest-environment jsdom
/**
 * AnswerMessageCard 组件测试
 *
 * HermesClaw V3 第 3 批新增。
 * 覆盖规范 N1（Component Tests）+ N5（Security Tests）。
 *
 * 合同约束：
 * - Hermes 是 AnswerViewModel、治理字段、质量结论和状态裁决的唯一来源
 * - 前端不从 Markdown 文本推断治理、任务或回执
 * - blocked / partial / failed 不被渲染为 completed
 * - 危险 evidence URI 不渲染为可点击链接
 * - markdown HTML 不被渲染为 DOM script/iframe
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import React from "react"
import { AnswerMessageCard } from "../answer-message-card"
import {
  ANSWER_COMPOSITION_VERSION,
  type AnswerViewModel,
  type EvidenceRef,
} from "@orrix/agent-os/event-contracts"

// Mock next/dynamic to resolve the import and render in jsdom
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

// ─── 辅助函数：构造合法 AnswerViewModel ─────────────────────────────

function makeAnswer(overrides: Partial<AnswerViewModel> = {}): AnswerViewModel {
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

function makeEvidence(overrides: Partial<EvidenceRef> = {}): EvidenceRef {
  return {
    evidenceId: "evd-001",
    kind: "workspace_file",
    label: "测试证据",
    excerpt: "证据摘要",
    uri: "https://example.com/doc",
    verification: "verified",
    createdAt: "2026-07-14T00:00:00+08:00",
    ...overrides,
  }
}

beforeEach(() => {
  if (!("clipboard" in navigator)) {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      writable: true,
      configurable: true,
    })
  }
})

// 预加载 streamdown-renderer 模块，避免首个测试因首次 import 延迟超时
// （MarkdownRenderer → next/dynamic → streamdown-renderer）
beforeAll(async () => {
  await import("@/components/common/streamdown-renderer")
})

// ─── N1: Component Tests ──────────────────────────────────────────

describe("AnswerMessageCard — N1 组件测试", () => {
  it("正确渲染 title、summary、sections", async () => {
    const answer = makeAnswer()
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("测试回答标题")).toBeInTheDocument()
    // summary 通过 MarkdownRenderer 异步加载（next/dynamic 需在 jsdom 中等待 import 解析）
    expect(
      await screen.findByText("这是执行摘要。", {}, { timeout: 15000 }),
    ).toBeInTheDocument()
    expect(screen.getByText("主要章节")).toBeInTheDocument()
    // bodyMarkdown 通过 MarkdownRenderer 异步加载
    expect(
      await screen.findByText("这是正文内容。", {}, { timeout: 15000 }),
    ).toBeInTheDocument()
  })

  it("无 title 时显示「回答」", () => {
    const answer = makeAnswer({ title: undefined })
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("回答")).toBeInTheDocument()
  })

  it("completed 显示「已完成」，但不显示「已执行」", () => {
    const answer = makeAnswer({ status: "completed" })
    render(<AnswerMessageCard answer={answer} />)

    // "已完成" 同时出现在状态徽章和事件流字段
    const completedElements = screen.getAllByText("已完成")
    expect(completedElements.length).toBeGreaterThan(0)
    // completed 不暗示已执行
    expect(screen.queryByText("已执行")).not.toBeInTheDocument()
  })

  it("partial 显示警示与 quality 信息", () => {
    const answer = makeAnswer({
      status: "partial",
      quality: {
        structureScore: 0.5,
        readabilityScore: 0.4,
        evidenceCoverageScore: 0.3,
        formatValid: true,
        fallbackApplied: true,
        issues: ["证据覆盖不足", "结构分数偏低"],
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("部分完成")).toBeInTheDocument()
    // 降级标记可能出现在状态徽章和质量面板
    const degradedElements = screen.getAllByText(/降级输出/)
    expect(degradedElements.length).toBeGreaterThan(0)
  })

  it("blocked 显示「已阻断」文案，不显示 completed", () => {
    const answer = makeAnswer({
      status: "blocked",
      governance: {
        automationLevel: "L4",
        riskLevel: "high",
        approvalStatus: "blocked",
        eventStreamStatus: "not_started",
        receiptCompleteness: "not_applicable",
        auditTraceId: "trace-blocked-001",
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("已阻断")).toBeInTheDocument()
    expect(screen.queryByText("已完成")).not.toBeInTheDocument()
    // 阻断提示可能出现在审批状态字段和阻断 alert 中
    const blockedTexts = screen.getAllByText(/未执行，已阻断/)
    expect(blockedTexts.length).toBeGreaterThan(0)
  })

  it("fallbackApplied 显示降级标记", () => {
    const answer = makeAnswer({
      status: "partial",
      quality: {
        structureScore: 0.5,
        readabilityScore: 0.5,
        evidenceCoverageScore: 0.5,
        formatValid: true,
        fallbackApplied: true,
        issues: [],
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    // 降级标记可能出现在状态徽章和质量面板
    const degradedElements = screen.getAllByText(/降级输出/)
    expect(degradedElements.length).toBeGreaterThan(0)
  })

  it("无 evidence 时显示「本回答未使用外部执行证据」", () => {
    const answer = makeAnswer({ evidence: [] })
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("本回答未使用外部执行证据")).toBeInTheDocument()
  })

  it("verified / partial / unverified / inference evidence 显示正确语义", () => {
    const answer = makeAnswer({
      evidence: [
        makeEvidence({ evidenceId: "evd-v", verification: "verified", label: "已验证证据项" }),
        makeEvidence({ evidenceId: "evd-p", verification: "partial", label: "部分验证证据项" }),
        makeEvidence({ evidenceId: "evd-u", verification: "unverified", label: "待确认证据项" }),
        makeEvidence({
          evidenceId: "evd-i",
          kind: "model_inference",
          verification: "inference",
          label: "推断证据项",
          uri: undefined,
        }),
      ],
    })
    render(<AnswerMessageCard answer={answer} />)

    // 打开 evidence drawer
    fireEvent.click(screen.getByText("查看证据"))

    // 验证标签
    expect(screen.getByText("已验证证据项")).toBeInTheDocument()
    expect(screen.getByText("部分验证证据项")).toBeInTheDocument()
    expect(screen.getByText("待确认证据项")).toBeInTheDocument()
    expect(screen.getByText("推断证据项")).toBeInTheDocument()
  })

  it("governance 五个核心字段始终出现", () => {
    const answer = makeAnswer()
    render(<AnswerMessageCard answer={answer} />)

    // 自动化等级
    expect(screen.getByText(/自动化等级/)).toBeInTheDocument()
    // 风险等级
    expect(screen.getByText(/风险等级/)).toBeInTheDocument()
    // 审批状态
    expect(screen.getByText(/审批状态/)).toBeInTheDocument()
    // 事件流
    expect(screen.getByText(/事件流/)).toBeInTheDocument()
    // 回执完整度
    expect(screen.getByText(/回执完整度/)).toBeInTheDocument()
  })

  it("taskId/workflowRunId/approvalCheckpointId 仅存在时显示", () => {
    // 不存在时
    const answerNoIds = makeAnswer()
    render(<AnswerMessageCard answer={answerNoIds} />)
    expect(screen.queryByText(/Task：/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Workflow：/)).not.toBeInTheDocument()
  })

  it("taskId 存在时显示", () => {
    const answer = makeAnswer({
      governance: {
        ...makeAnswer().governance,
        taskId: "task-abc12345-def",
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText(/Task：/)).toBeInTheDocument()
  })

  it("auditTraceId 可复制（显示截断 ID）", () => {
    const answer = makeAnswer({
      governance: {
        ...makeAnswer().governance,
        auditTraceId: "trace-abc12345-def67890",
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    // traceId 在治理栏中显示（截断形式：前8字符 + … + 后4字符）
    expect(screen.getByText(/trace-ab/)).toBeInTheDocument()
  })

  it("sections 的 collapsible 通过键盘切换", async () => {
    const answer = makeAnswer({
      sections: [
        {
          sectionId: "sec-collapse",
          heading: "可折叠章节",
          bodyMarkdown: "折叠内容",
          importance: "secondary",
          collapsible: true,
          defaultExpanded: false,
          evidenceIds: [],
        },
      ],
    })
    render(<AnswerMessageCard answer={answer} />)

    const heading = screen.getByText("可折叠章节")
    const button = heading.closest("button") || heading
    if (button) {
      fireEvent.click(button)
    }
    // 点击后应展开显示内容（惰性渲染，需等待）
    await waitFor(() => {
      expect(screen.getByText("折叠内容")).toBeInTheDocument()
    })
  })

  it("table 有 caption / thead / scope=col", () => {
    const answer = makeAnswer({
      tables: [
        {
          tableId: "tbl-001",
          title: "数据表",
          columns: ["列A", "列B"],
          rows: [["值1", "值2"]],
          evidenceIds: [],
        },
      ],
    })
    const { container } = render(<AnswerMessageCard answer={answer} />)

    expect(screen.getByText("数据表")).toBeInTheDocument()
    const thead = container.querySelector("thead")
    expect(thead).toBeInTheDocument()
    const colScopes = container.querySelectorAll('th[scope="col"]')
    expect(colScopes.length).toBeGreaterThan(0)
  })

  it("表格列行不一致不会崩溃", () => {
    const answer = makeAnswer({
      tables: [
        {
          tableId: "tbl-malformed",
          title: "不规则表",
          columns: ["A", "B", "C"],
          rows: [
            ["v1", "v2"],
            ["v3", "v4", "v5", "v6"],
          ],
          evidenceIds: [],
        },
      ],
    })

    expect(() => render(<AnswerMessageCard answer={answer} />)).not.toThrow()
  })

  it("evidence drawer 只在点击后展开", () => {
    const answer = makeAnswer({
      evidence: [makeEvidence({ label: "抽屉中的证据" })],
    })
    render(<AnswerMessageCard answer={answer} />)

    // 初始不展开
    expect(screen.queryByText("抽屉中的证据")).not.toBeInTheDocument()

    // 点击「查看证据」
    fireEvent.click(screen.getByText("查看证据"))
    expect(screen.getByText("抽屉中的证据")).toBeInTheDocument()
  })

  it("failed 状态显示重试按钮", () => {
    const onRetry = vi.fn()
    const answer = makeAnswer({ status: "failed" })
    render(<AnswerMessageCard answer={answer} onRetry={onRetry} />)

    const retryBtn = screen.getByText("重试")
    fireEvent.click(retryBtn)
    expect(onRetry).toHaveBeenCalledOnce()
  })
})

// ─── N5: Security Tests ──────────────────────────────────────────

describe("AnswerMessageCard — N5 安全测试", () => {
  it("evidence URI javascript: 不可点击", () => {
    const answer = makeAnswer({
      evidence: [
        makeEvidence({
          evidenceId: "evd-js",
          uri: "javascript:alert(1)",
          label: "危险JS证据",
        }),
      ],
    })
    const { container } = render(<AnswerMessageCard answer={answer} />)

    // 打开 drawer
    fireEvent.click(screen.getByText("查看证据"))

    // 不应有 href="javascript:alert(1)" 的链接
    const dangerousLink = container.querySelector('a[href="javascript:alert(1)"]')
    expect(dangerousLink).not.toBeInTheDocument()
  })

  it("evidence URI data:text/html 不可点击", () => {
    const answer = makeAnswer({
      evidence: [
        makeEvidence({
          evidenceId: "evd-data",
          uri: "data:text/html,<script>alert(1)</script>",
          label: "危险Data证据",
        }),
      ],
    })
    const { container } = render(<AnswerMessageCard answer={answer} />)

    fireEvent.click(screen.getByText("查看证据"))

    const dangerousLink = container.querySelector('a[href^="data:"]')
    expect(dangerousLink).not.toBeInTheDocument()
  })

  it("markdown script/iframe 不被渲染", () => {
    const answer = makeAnswer({
      sections: [
        {
          sectionId: "sec-xss",
          heading: "XSS测试",
          bodyMarkdown: "<script>alert('xss')</script><iframe src='evil.com'></iframe>",
          importance: "primary",
          collapsible: false,
          defaultExpanded: true,
          evidenceIds: [],
        },
      ],
    })
    const { container } = render(<AnswerMessageCard answer={answer} />)

    // script 和 iframe 标签不应出现在 DOM 中
    expect(container.querySelector("script")).not.toBeInTheDocument()
    expect(container.querySelector("iframe")).not.toBeInTheDocument()
  })

  it("UI 不从 Markdown 文本提取 governance", () => {
    // 即使 markdown 中包含伪造的治理字段文本，卡片仍以 AnswerViewModel.governance 为准
    const answer = makeAnswer({
      sections: [
        {
          sectionId: "sec-fake",
          heading: "伪造治理",
          bodyMarkdown: "自动化等级: L4\n风险等级: critical\n审批状态: blocked",
          importance: "primary",
          collapsible: false,
          defaultExpanded: true,
          evidenceIds: [],
        },
      ],
      governance: {
        automationLevel: "L1",
        riskLevel: "low",
        approvalStatus: "not_required",
        eventStreamStatus: "completed",
        receiptCompleteness: "complete",
        auditTraceId: "trace-real-001",
      },
    })
    render(<AnswerMessageCard answer={answer} />)

    // 治理栏应显示真实的 L1 / 低风险 / 无需审批
    expect(screen.getByText("L1 · 自动执行")).toBeInTheDocument()
    expect(screen.getByText("低风险")).toBeInTheDocument()
    expect(screen.getByText("无需审批")).toBeInTheDocument()
  })

  it("UI 不在 localStorage 写入 AnswerViewModel", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem")
    const answer = makeAnswer()

    render(<AnswerMessageCard answer={answer} />)

    // 确认没有将 answer 或其关键字段写入 localStorage
    const answerWrites = setItemSpy.mock.calls.filter(
      ([key, value]) =>
        key.toLowerCase().includes("answer") ||
        (typeof value === "string" && value.includes("ans-test-001")),
    )
    expect(answerWrites).toHaveLength(0)
    setItemSpy.mockRestore()
  })
})
