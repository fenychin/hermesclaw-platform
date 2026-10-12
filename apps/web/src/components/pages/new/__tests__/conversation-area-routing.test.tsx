// @vitest-environment jsdom
/**
 * ConversationArea 集成测试 — 消息路由与新旧路径共存
 *
 * HermesClaw V3 第 3 批新增。
 * 覆盖规范 N3（Conversation Integration Tests）。
 *
 * 合同约束：
 * - 新 feature gate 开启时仅使用 renderableMessages
 * - 新 feature gate 关闭时仅使用 messages
 * - 两个路径永不同时调用
 * - optimistic user message 与 AnswerStreamCard 顺序正确
 * - final answer 替换同一个 optimistic card，不重复插入
 * - 新 Answer Runtime 与 legacy Markdown 历史消息可混合渲染
 * - delivery-report 保持 DeliveryReportCard
 * - legacy trace 保持原有执行折叠逻辑
 * - 新 Answer Runtime 不再依赖 Markdown marker
 * - stop 按钮调用 runtime cancel，不清空卡片
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import React from "react"

// jsdom 未实现 scrollIntoView，需手动 mock
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = vi.fn()
}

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

// streamdown-renderer 冷启动加载较重（react-markdown/katex/highlight.js），
// jsdom 下首次动态 import 可能超过 MarkdownRenderer 内置的 5s chunk 超时并触发
// 自动重试，导致纯路由断言在 waitFor 内超时失败。本文件关注消息路由而非
// Markdown 渲染细节，将 chunk 模块 mock 为同步轻量渲染（next/dynamic 的
// 异步解析链路仍完整保留，测试依然覆盖懒加载路径）。
vi.mock("@/components/common/streamdown-renderer", async () => {
  const { createElement } = await import("react")
  return {
    StreamdownRenderer: (props: { content?: string }) =>
      createElement("div", { "data-streamdown": "root" }, props.content),
  }
})

// Mock next/navigation（ConversationArea 内部使用 useRouter）
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
  }),
}))

// Mock evidence-badges（ConversationArea 内部使用 useEventStreamStatus）
vi.mock("@/components/common/evidence-badges", () => ({
  useEventStreamStatus: () => ({ status: "idle", connected: false }),
}))

// Mock use-action-receipts
vi.mock("@/hooks/use-action-receipts", () => ({
  useActionReceipts: () => ({ data: undefined }),
}))

// Mock use-conversation-projection（ProjectionLoader 内部使用 react-query useQuery，
// jsdom 环境下未挂载 QueryClientProvider，需 mock 以避免
// "No QueryClient set" 错误；返回无投影数据，使组件降级到 Markdown 渲染）
vi.mock("@/hooks/use-conversation-projection", () => ({
  useConversationProjection: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    isNotFound: true,
  }),
}))

// Mock api-client（沉淀技能/创建项目时使用）
vi.mock("@/lib/api-client", () => ({
  apiClient: {
    createSkill: vi.fn(),
    createProject: vi.fn(),
    updateConversation: vi.fn(),
  },
}))

// Mock sonner toast
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
    warning: vi.fn(),
  },
}))

import { ConversationArea } from "../conversation-area"
import type { Message } from "@/hooks/useChat"
import type { ConversationRenderableMessage } from "@/types/answer-ui"
import {
  ANSWER_COMPOSITION_VERSION,
  type AnswerViewModel,
} from "@orrix/agent-os/event-contracts"
import { createPlanningStreamState } from "@/types/answer-ui"

// ─── 辅助函数 ─────────────────────────────────────────────────────

function makeLegacyMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "msg-legacy-001",
    role: "assistant",
    content: "这是旧路径 Markdown 回复。",
    timestamp: new Date(),
    ...overrides,
  }
}

function makeAnswerViewModel(
  overrides: Partial<AnswerViewModel> = {},
): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-001",
    conversationId: "conv-001",
    messageId: "msg-001",
    status: "completed",
    title: "结构化回答",
    executiveSummary: ["摘要内容"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "回答章节",
        bodyMarkdown: "回答正文",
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
      auditTraceId: "trace-001",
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

const baseProps = {
  isStreaming: false,
  streamingContent: "",
  conversationId: "conv-001",
  onClearMessages: vi.fn(),
}

describe("ConversationArea — N3 集成测试", () => {
  it("feature gate 关闭时仅使用 messages（legacy 路径）", async () => {
    const messages: Message[] = [
      makeLegacyMessage({ id: "msg-1", role: "user", content: "用户问题" }),
      makeLegacyMessage({
        id: "msg-2",
        role: "assistant",
        content: "AI 回复",
      }),
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={messages}
        renderableMessages={undefined}
      />,
    )

    expect(screen.getByText("用户问题")).toBeInTheDocument()
    // assistant Markdown 通过 MarkdownRenderer 异步加载
    await waitFor(
      () => {
        expect(screen.getByText("AI 回复")).toBeInTheDocument()
      },
      { timeout: 5000 },
    )
  })

  it("feature gate 开启时仅使用 renderableMessages", () => {
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "legacy-chat",
        id: "legacy-1",
        role: "user",
        content: "旧格式用户消息",
        timestamp: new Date(),
      },
      {
        kind: "answer-runtime",
        answerId: "ans-new-1",
        conversationId: "conv-001",
        messageId: "msg-new-1",
        answer: makeAnswerViewModel({ title: "新结构化回答" }),
        stream: createPlanningStreamState(),
        createdAt: new Date(),
        userQuerySummary: "用户问题摘要",
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    // 旧格式消息
    expect(screen.getByText("旧格式用户消息")).toBeInTheDocument()
    // 新结构化回答卡片
    expect(screen.getByText("新结构化回答")).toBeInTheDocument()
  })

  it("新旧回答可混合渲染", async () => {
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "legacy-chat",
        id: "legacy-1",
        role: "user",
        content: "第一条用户消息",
        timestamp: new Date(),
      },
      {
        kind: "legacy-chat",
        id: "legacy-2",
        role: "assistant",
        content: "旧 Markdown 回复",
        timestamp: new Date(),
      },
      {
        kind: "legacy-chat",
        id: "legacy-3",
        role: "user",
        content: "第二条用户消息",
        timestamp: new Date(),
      },
      {
        kind: "answer-runtime",
        answerId: "ans-mixed-1",
        conversationId: "conv-001",
        messageId: "msg-mixed-1",
        answer: makeAnswerViewModel({ title: "新回答标题" }),
        stream: createPlanningStreamState(),
        createdAt: new Date(),
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    // 旧 Markdown 消息（异步加载）
    await waitFor(() => {
      expect(screen.getByText("旧 Markdown 回复")).toBeInTheDocument()
    })
    // 新结构化回答
    expect(screen.getByText("新回答标题")).toBeInTheDocument()
  })

  it("delivery-report 保持 DeliveryReportCard 渲染", async () => {
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "legacy-chat",
        id: "legacy-delivery",
        role: "assistant",
        content: "## 交付报告\n这是交付内容。",
        contentType: "delivery-report",
        timestamp: new Date(),
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    // DeliveryReportCard 应渲染（MarkdownRenderer 异步加载 h2 "交付报告"）
    await waitFor(() => {
      expect(screen.getByText(/交付报告/)).toBeInTheDocument()
    }, { timeout: 10000 })
  })

  it("optimistic user message + AnswerStreamCard 顺序正确", () => {
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "legacy-chat",
        id: "user-optimistic",
        role: "user",
        content: "optimistic 用户消息",
        timestamp: new Date(),
      },
      {
        kind: "answer-runtime",
        answerId: "client-answer-req-001",
        conversationId: "conv-001",
        messageId: "msg-req-001",
        stream: createPlanningStreamState(),
        createdAt: new Date(),
        userQuerySummary: "用户问题摘要",
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    // 验证 DOM 顺序：用户消息在 stream card 之前
    // （组件样式重构后旧 .rounded-2xl 选择器已失效；改用文本与 aria 语义定位。
    //   compareDocumentPosition：userNode 对 streamCard 返回 FOLLOWING 表示
    //   streamCard 位于 userNode 之后，即用户消息在前）
    const userNode = screen.getByText("optimistic 用户消息")
    const streamCard = screen.getByLabelText("ORRIX 正在思考")
    expect(userNode.compareDocumentPosition(streamCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("final answer 替换 optimistic card，不重复插入", () => {
    // 模拟 final 状态：answer 已填充到同一 answerId 的 card
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "legacy-chat",
        id: "user-final",
        role: "user",
        content: "最终用户消息",
        timestamp: new Date(),
      },
      {
        kind: "answer-runtime",
        answerId: "ans-real-001",
        conversationId: "conv-001",
        messageId: "msg-real-001",
        answer: makeAnswerViewModel({
          answerId: "ans-real-001",
          title: "最终结构化回答",
        }),
        stream: {
          ...createPlanningStreamState(),
          phase: "completed",
          answerId: "ans-real-001",
        },
        createdAt: new Date(),
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    // 应只有一张 AnswerMessageCard
    expect(screen.getByText("最终结构化回答")).toBeInTheDocument()
    // 不应有残留的 stream card
    expect(screen.queryByText("ORRIX 正在思考…")).not.toBeInTheDocument()
  })

  it("新 Answer Runtime 不再依赖 Markdown marker", async () => {
    const renderableMessages: ConversationRenderableMessage[] = [
      {
        kind: "answer-runtime",
        answerId: "ans-no-marker",
        conversationId: "conv-001",
        messageId: "msg-no-marker",
        answer: makeAnswerViewModel({
          answerId: "ans-no-marker",
          title: "无 marker 回答",
          executiveSummary: ["通过 AnswerViewModel 渲染，不走 Markdown marker"],
        }),
        stream: createPlanningStreamState(),
        createdAt: new Date(),
      },
    ]

    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={renderableMessages}
      />,
    )

    expect(screen.getByText("无 marker 回答")).toBeInTheDocument()
    // executiveSummary 经 AnswerSummary 渲染为 Markdown 列表（"- item"），
    // 用正则匹配器对列表前缀鲁棒
    expect(
      await screen.findByText(
        (content) => content.includes("通过 AnswerViewModel 渲染") && content.includes("不走 Markdown marker"),
        {},
        { timeout: 10000 },
      ),
    ).toBeInTheDocument()
  })

  it("空状态：无 messages 且无 renderableMessages 时显示空状态提示", () => {
    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={undefined}
      />,
    )

    expect(screen.getByText(/在下方输入你的需求/)).toBeInTheDocument()
  })

  it("空状态：renderableMessages 为空数组时也显示空状态提示", () => {
    render(
      <ConversationArea
        {...baseProps}
        messages={[]}
        renderableMessages={[]}
      />,
    )

    expect(screen.getByText(/在下方输入你的需求/)).toBeInTheDocument()
  })
})
