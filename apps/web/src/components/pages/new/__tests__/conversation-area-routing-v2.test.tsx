// @vitest-environment jsdom
// 测试文件中 mock 的事件捕获 / 动态数据形态必须用 any；本测试文件统一豁免
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * PR-1：ConversationArea V2 报告路由分发测试
 *
 * 覆盖：
 *  - V2 marker 命中 → <ResearchReportCardV2/> 渲染（PR-2）
 *  - V2 marker 命中但 schema 失败 → 不裸露 JSON，降级条可见，POST /api/audit/research-report-degraded
 *  - 无 V2 marker，存在 V1 REPORT_JSON → 走旧 ResearchReportCard（V1 兼容）
 *  - delivery-report contentType 仍走 DeliveryReportCard，不被 V2 拦截
 *  - V1 + V2 marker 共存时优先 V2
 *
 * 注意：本测试走旧路径（messages prop）；新路径（renderableMessages）由 conversation-area-routing.test.tsx 覆盖
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import React from "react"

// PR-2 起：V2 卡片挂载 recharts + 多个 Sheet,测试套件级放宽 timeout；
// 全量并行（469 文件）时动态 import + chunk 加载开销被放大可超 15s，故放宽到 30s
vi.setConfig({ testTimeout: 30_000 })

// 防止 next/dynamic 在 jsdom 中卡住异步
vi.mock("next/dynamic", () => ({
  default: (importFn: () => Promise<any>) => {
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))

vi.mock("@/components/common/evidence-badges", () => ({
  useEventStreamStatus: () => ({ status: "idle", connected: false }),
}))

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

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    createSkill: vi.fn(),
    createProject: vi.fn(),
    updateConversation: vi.fn(),
    getWorkflowRunStatus: vi.fn(async () => null),
    saveReport: vi.fn(async () => ({ id: "rpt-mock", title: "mock", createdAt: new Date().toISOString() })),
  },
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), warning: vi.fn() },
}))

if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = vi.fn()
}

// ============ Fixtures ============

const FIX_V2_REPORT = {
  schemaVersion: "2.0",
  reportId: "rpt_001",
  taskId: "task_001",
  workflowRunId: "wfr_001",
  traceId: "trace-v2-001",
  title: "V2 报告标题",
  directAnswer: "V2 一句话结论：测试占位。",
  scope: "测试范围",
  confidence: "high",
  limitations: [],
  keyFindings: [
    {
      id: "f1",
      kind: "fact",
      claim: "事实 1",
      implication: "含义",
      confidence: "high",
      evidenceRefs: [{ evidenceId: "ev1", sourceId: "src1", relevance: 0.9 }],
    },
    {
      id: "f2",
      kind: "inference",
      claim: "推断 1",
      implication: "含义",
      confidence: "medium",
      evidenceRefs: [{ evidenceId: "ev2", sourceId: "src2", relevance: 0.6 }],
    },
    {
      id: "f3",
      kind: "recommendation",
      claim: "建议",
      implication: "含义",
      confidence: "high",
      evidenceRefs: [],
    },
  ],
  sections: [
    {
      id: "s1",
      heading: "章节 1",
      purpose: "目的 1",
      takeaways: ["要点"],
      bodyMarkdown: "正文",
      evidenceRefs: [],
      defaultExpanded: true,
    },
    {
      id: "s2",
      heading: "章节 2",
      purpose: "目的 2",
      takeaways: ["要点"],
      bodyMarkdown: "正文",
      evidenceRefs: [],
      defaultExpanded: false,
    },
  ],
  comparisons: [],
  charts: [],
  recommendations: [],
  sources: [
    {
      sourceId: "src1",
      title: "来源 1",
      url: "https://example.com/a",
      credibility: 0.85,
    },
  ],
  quality: { status: "passed", score: 0.9, issues: [] },
  generatedAt: "2026-07-15T00:00:00.000Z",
}

function v2Marker(): string {
  return `<!-- RESEARCH_REPORT_V2: ${JSON.stringify(FIX_V2_REPORT)} -->`
}

function v1Marker(): string {
  const v1 = {
    title: "V1 标题",
    summary: "V1 一句话结论",
    sections: [{ heading: "V1 章节", body: "V1 内容" }],
    insights: ["V1 洞见 1"],
    sources: [{ url: "https://example.com/v1", title: "V1 来源" }],
  }
  return `<!-- REPORT_JSON: ${JSON.stringify(v1)} -->`
}

// ============ 测试用例 ============

describe("ConversationArea — V2 报告路由分发（PR-1）", () => {
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchSpy = vi.fn().mockResolvedValue({ ok: true })
    // vi.stubGlobal 保证 fetchSpy 在每个测试/同 env 文件之间被隔离；避免跨文件沾染
    vi.stubGlobal("fetch", fetchSpy as unknown as typeof fetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("V2 marker 命中 → 渲染 V2 placeholder（不做 fetch / 不进降级）", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-v2-ok",
        role: "assistant" as const,
        content: `AI 简单回复\n\n${v2Marker()}\n\n后续说明`,
        timestamp: new Date(),
        traceId: "trace-v2-001",
        workflowRunId: "wfr_001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
      />,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2"),
      ).toBeInTheDocument()
    })
    expect(screen.getByTestId("research-report-card-v2-title")).toHaveTextContent(
      "V2 报告标题",
    )
    expect(
      screen.getByTestId("research-report-card-v2-schema-version"),
    ).toHaveTextContent("2.0")
    expect(
      screen.getByTestId("research-report-card-v2-quality-status"),
    ).toHaveTextContent(/通过/)
    // 不应触发 audit POST（success 路径不打 audit）；改用其它断言
    const auditCalls = fetchSpy.mock.calls.filter(
      ([url]) => typeof url === "string" && url.includes("/api/audit/research-report-degraded"),
    )
    expect(auditCalls).toHaveLength(0)
    // 不应出现 V1 卡片 / V2 降级条
    expect(
      screen.queryByTestId("research-report-card-v2-degraded"),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId("research-report-card"),
    ).not.toBeInTheDocument()
  })

  it("旧版 Markdown 深度研究报告末尾渲染「生成演示 PPT」指引卡片", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-legacy-deep-report",
        role: "assistant" as const,
        content: `# 深度研究报告：外贸电商生存法则\n\n> **研究主题**：外贸电商\n> **参考来源**：3 个来源\n\n正文内容片段\n\n## 参考来源\n\n1. [来源一](https://example.com/a)`,
        timestamp: new Date(),
        traceId: "trace-legacy-001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
        onGeneratePpt={vi.fn()}
      />,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId("ppt-generation-card"),
      ).toBeInTheDocument()
    })
    // 取材副标题应解析出报告标题
    expect(screen.getByTestId("ppt-generation-subtitle").textContent).toContain(
      "外贸电商生存法则",
    )
  })

  it("普通纯 Markdown 消息（非深度报告）不渲染指引卡片", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-plain",
        role: "assistant" as const,
        content: "这是一段普通回复，不含报告标记。",
        timestamp: new Date(),
        traceId: "trace-plain-001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
        onGeneratePpt={vi.fn()}
      />,
    )

    // 卡片为普通静态组件同步渲染；非深度报告不应出现
    expect(
      screen.queryByTestId("ppt-generation-card"),
    ).not.toBeInTheDocument()
  })

  it("普通回复提到「深度研究完成」但非报告，不误挂指引卡（防重复）", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-mention-only",
        role: "assistant" as const,
        content:
          "好的，深度研究已完成，以下是我的补充说明：\n\n正文内容…",
        timestamp: new Date(),
        traceId: "trace-mention-001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
        onGeneratePpt={vi.fn()}
      />,
    )

    // 首行非 `# 深度研究报告`，且无 `## 参考来源` 段 → 不渲染指引卡
    expect(
      screen.queryByTestId("ppt-generation-card"),
    ).not.toBeInTheDocument()
  })

  it("V2 marker 命中但 schema 失败 → 降级条 + audit POST + 不裸露 JSON", async () => {
    const { ConversationArea } = await import("../conversation-area")

    // 用缺 sources + schemaVersion="2.0" 的非法 fixture（V2 schema 必拒）
    const broken = JSON.parse(JSON.stringify(FIX_V2_REPORT))
    delete broken.sources
    const brokenMarker = `<!-- RESEARCH_REPORT_V2: ${JSON.stringify(broken)} -->`

    const messages = [
      {
        id: "msg-v2-bad",
        role: "assistant" as const,
        content: `AI 文本\n\n${brokenMarker}\n\n后续说明`,
        timestamp: new Date(),
        traceId: "trace-bad-001",
        workflowRunId: "wfr_bad_001",
        workspaceId: "ws_test_001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-bad-001"
        messages={messages as any}
        renderableMessages={undefined}
      />,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2-degraded"),
      ).toBeInTheDocument()
    })
    expect(
      screen.queryByTestId("research-report-card-v2"),
    ).not.toBeInTheDocument()

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/audit/research-report-degraded",
        expect.objectContaining({ method: "POST" }),
      )
    })
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    const payload = JSON.parse(String(init.body))
    expect(payload.messageId).toBe("msg-v2-bad")
    expect(payload.schemaVersion).toBe("2.0")
    expect(payload.traceId).toBe("trace-bad-001")
    expect(payload.workflowRunId).toBe("wfr_bad_001")
    expect(payload.previewLength).toBeGreaterThan(0)
    expect(payload.issues.length).toBeGreaterThan(0)
  })

  it("无 V2 marker / 存在 V1 REPORT_JSON → 走旧 ResearchReportCard", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-v1-only",
        role: "assistant" as const,
        content: `AI 文本\n\n${v1Marker()}\n\n后续说明`,
        timestamp: new Date(),
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId("research-report-card")).toBeInTheDocument()
    })
    expect(
      screen.queryByTestId("research-report-card-v2"),
    ).not.toBeInTheDocument()
    // V1 不写 audit
    const auditCalls = fetchSpy.mock.calls.filter(
      ([url]) => typeof url === "string" && url.includes("/api/audit/research-report-degraded"),
    )
    expect(auditCalls).toHaveLength(0)
  })

  it("delivery-report contentType 仍走 DeliveryReportCard，不被 V2 拦截", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-delivery",
        role: "assistant" as const,
        content: "## 交付报告\n普通交付 Markdown 内容。",
        timestamp: new Date(),
        contentType: "delivery-report",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
      />,
    )

    // 等 MarkdownRenderer 懒加载完 — 不直接断言标题（异步+可能 split）
    // 改为：不被 V2 卡片顶替，且不被 V2 降级条顶替
    await waitFor(
      () => {
        expect(
          screen.queryByTestId("research-report-card-v2"),
        ).not.toBeInTheDocument()
        expect(
          screen.queryByTestId("research-report-card-v2-degraded"),
        ).not.toBeInTheDocument()
        // V1 research-report 也不应被选中
        expect(
          screen.queryByTestId("research-report-card"),
        ).not.toBeInTheDocument()
      },
      { timeout: 3000 },
    )
  })

  it("V1 + V2 marker 共存 → 优先 V2 完整卡", async () => {
    const { ConversationArea } = await import("../conversation-area")

    const messages = [
      {
        id: "msg-both",
        role: "assistant" as const,
        content: `${v1Marker()}\n\n${v2Marker()}\n\n尾注`,
        timestamp: new Date(),
        traceId: "trace-both-001",
        workflowRunId: "wfr_both_001",
      },
    ]

    render(
      <ConversationArea
        isStreaming={false}
        streamingContent=""
        conversationId="conv-001"
        messages={messages as any}
        renderableMessages={undefined}
      />,
    )

    await waitFor(() => {
      expect(
        screen.getByTestId("research-report-card-v2"),
      ).toBeInTheDocument()
    })
    expect(
      screen.queryByTestId("research-report-card"),
    ).not.toBeInTheDocument()
    const auditCalls = fetchSpy.mock.calls.filter(
      ([url]) => typeof url === "string" && url.includes("/api/audit/research-report-degraded"),
    )
    expect(auditCalls).toHaveLength(0)
  })
})
