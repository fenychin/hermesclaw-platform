/**
 * R3 回归测试 — stripMatchedResearchMarkers 流式裸 JSON 闪烁修复
 *
 * 背景：
 * - 研究报告以 marker 文本（`<!-- RESEARCH_REPORT_V2:{...} -->` 或
 *   `<!-- REPORT_JSON:{...} -->`）内嵌在消息 content 中。
 * - conversation-blocks-renderer.tsx L1185 在流式模式下调用
 *   stripMatchedResearchMarkers，但旧实现只在「解析成功」时剥离 marker。
 * - 流式中 marker 尚未闭合（缺 `-->` / 缺 JSON 闭合括号）时，解析失败，
 *   marker 原文（含裸 JSON）被 MarkdownRenderer 渲染为段落 / 列表 / 字符串，
 *   产生闪烁。
 *
 * R3 修复策略（纯函数，isStreaming 参数）：
 * - 非流式（默认）：保持原有自协调原则——只剥离「解析成功」的 marker，
 *   解析失败保留原文（由降级路径处理 + 审计）。
 * - 流式（isStreaming=true）：检测到 marker 开头但解析失败时，
 *   剥离 marker 开头到字符串末尾，保留 marker 之前的正文，
 *   防止裸 JSON 闪烁。流式结束后由非流式调用走完整解析。
 *
 * 测试覆盖：
 * - V2 marker：流式未闭合 / 流式闭合但 schema 失败 / 流式合法 / 非流式未闭合
 * - V1 marker：流式未闭合 / 流式合法 / 非流式未闭合
 * - 边缘：无 marker / 空字符串 / 正文 + 末尾未闭合 marker
 */
import { describe, it, expect } from "vitest"
import { stripMatchedResearchMarkers } from "../strip-research-markers"
import { RESEARCH_REPORT_V2_VERSION } from "@orrix/agent-os/event-contracts"

// === Fixture：完整合法的 V2 报告（用于「合法 marker 被剥离」正向测试） ===
function makeValidV2Body(): Record<string, unknown> {
  return {
    schemaVersion: RESEARCH_REPORT_V2_VERSION,
    reportId: "rpt_test_001",
    taskId: "task-test-123",
    workflowRunId: "wf-run-test-456",
    traceId: "trace-test-789",
    title: "测试研究报告标题",
    directAnswer: "一句话结论占位。",
    scope: "覆盖范围占位。",
    confidence: "medium",
    limitations: ["限制 1"],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "事实 1",
        implication: "含义 1",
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
        claim: "建议 1",
        implication: "含义",
        confidence: "high",
        evidenceRefs: [],
      },
    ],
    sections: [
      {
        id: "s1",
        heading: "章节 1",
        purpose: "目的",
        takeaways: ["要点 1"],
        bodyMarkdown: "正文 markdown",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "章节 2",
        purpose: "目的 2",
        takeaways: ["要点 1"],
        bodyMarkdown: "正文 2",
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
        url: "https://example.com/article-1",
        publisher: "Publisher A",
        publishedAt: "2026-01-01",
        credibility: 0.85,
      },
    ],
    quality: {
      status: "passed",
      score: 0.9,
      issues: [],
    },
    generatedAt: "2026-07-15T00:00:00.000Z",
  }
}

// === Fixture：完整合法的 V1 报告 ===
function makeValidV1Body(): Record<string, unknown> {
  return {
    title: "V1 研究报告",
    summary: "一句话结论占位。",
    sections: [
      { heading: "章节 1", body: "正文 1" },
    ],
    insights: ["见解 1"],
    sources: [
      { url: "https://example.com/v1-src", title: "V1 来源" },
    ],
  }
}

// ============================================================
// R3-V2：RESEARCH_REPORT_V2 marker 流式行为
// ============================================================
describe("R3 — V2 marker (RESEARCH_REPORT_V2) 流式行为", () => {
  it("流式 + 未闭合 V2 marker（缺 `-->`，JSON 未闭合）：剥离 marker 到末尾，保留 marker 之前正文", () => {
    // 流式中段：marker 开始但 JSON 尚未闭合
    const streamContent = `正在研究...\n\n<!-- RESEARCH_REPORT_V2:{"schemaVersion":"2.0","title":"partial`
    const result = stripMatchedResearchMarkers(streamContent, { isStreaming: true })

    // 期望：marker 起点到末尾全部剥离，只保留 "正在研究..."
    expect(result).toBe("正在研究...")
    // 关键断言：不应出现裸 JSON / marker 残留
    expect(result).not.toContain("RESEARCH_REPORT_V2")
    expect(result).not.toContain("schemaVersion")
    expect(result).not.toContain("<!--")
  })

  it("流式 + V2 marker 完整但 schema 校验失败：剥离 marker 到末尾", () => {
    // marker 已闭合（`-->` 存在，JSON 完整），但缺 keyFindings/sections 等必填字段
    const invalidV2Json = JSON.stringify({
      schemaVersion: "2.0",
      reportId: "rpt_x",
      taskId: "task-x",
      title: "不合法的报告",
      // 缺 directAnswer/scope/keyFindings/sections/sources/quality/generatedAt
    })
    const streamContent = `# 报告标题\n\n<!-- RESEARCH_REPORT_V2:${invalidV2Json} -->\n\n尾部正文`
    const result = stripMatchedResearchMarkers(streamContent, { isStreaming: true })

    // 期望：marker 起点到末尾全部剥离（含"尾部正文"，因为流式时它可能还在变化）
    expect(result).toBe("# 报告标题")
    expect(result).not.toContain("RESEARCH_REPORT_V2")
    expect(result).not.toContain("尾部正文")
  })

  it("流式 + V2 marker 完整且 schema 合法：走原有逻辑剥离 marker，保留其余正文", () => {
    const validV2Json = JSON.stringify(makeValidV2Body())
    const streamContent = `# 研究开始\n\n<!-- RESEARCH_REPORT_V2:${validV2Json} -->\n\n# 总结`
    const result = stripMatchedResearchMarkers(streamContent, { isStreaming: true })

    // 期望：marker 被剥离，前后正文都保留
    expect(result).toContain("# 研究开始")
    expect(result).toContain("# 总结")
    expect(result).not.toContain("RESEARCH_REPORT_V2")
    expect(result).not.toContain("schemaVersion")
  })

  it("非流式 + 未闭合 V2 marker：保留原文（旧行为，由降级路径处理）", () => {
    const streamContent = `正在研究...\n\n<!-- RESEARCH_REPORT_V2:{"schemaVersion":"2.0","title":"partial`
    const result = stripMatchedResearchMarkers(streamContent) // 默认 isStreaming=false

    // 期望：原文保留（非流式由降级路径处理 + 审计）
    expect(result).toBe(streamContent)
    expect(result).toContain("RESEARCH_REPORT_V2")
    expect(result).toContain("schemaVersion")
  })

  it("非流式 + V2 marker 完整但 schema 校验失败：保留原文（旧行为）", () => {
    const invalidV2Json = JSON.stringify({
      schemaVersion: "2.0",
      reportId: "rpt_x",
      taskId: "task-x",
      title: "不合法的报告",
    })
    const streamContent = `# 报告\n\n<!-- RESEARCH_REPORT_V2:${invalidV2Json} -->`
    const result = stripMatchedResearchMarkers(streamContent) // 默认 isStreaming=false

    // 期望：原文保留
    expect(result).toBe(streamContent)
    expect(result).toContain("RESEARCH_REPORT_V2")
  })
})

// ============================================================
// R3-V1：REPORT_JSON marker 流式行为
// ============================================================
describe("R3 — V1 marker (REPORT_JSON) 流式行为", () => {
  it("流式 + 未闭合 V1 marker（缺 `-->`）：剥离 marker 到末尾", () => {
    // 流式中段：marker 开始但 `-->` 未出现
    const streamContent = `正在搜索...\n\n<!-- REPORT_JSON:{"title":"partial","summary":"partial`
    const result = stripMatchedResearchMarkers(streamContent, { isStreaming: true })

    // 期望：marker 起点到末尾全部剥离
    expect(result).toBe("正在搜索...")
    expect(result).not.toContain("REPORT_JSON")
    expect(result).not.toContain("title")
    expect(result).not.toContain("<!--")
  })

  it("流式 + V1 marker 完整且 schema 合法：走原有逻辑剥离 marker", () => {
    const validV1Json = JSON.stringify(makeValidV1Body())
    const streamContent = `# 搜索结果\n\n<!-- REPORT_JSON:${validV1Json} -->\n\n# 总结`
    const result = stripMatchedResearchMarkers(streamContent, { isStreaming: true })

    // 期望：marker 被剥离，前后正文保留
    expect(result).toContain("# 搜索结果")
    expect(result).toContain("# 总结")
    expect(result).not.toContain("REPORT_JSON")
  })

  it("非流式 + 未闭合 V1 marker：保留原文（旧行为）", () => {
    const streamContent = `正在搜索...\n\n<!-- REPORT_JSON:{"title":"partial"`
    const result = stripMatchedResearchMarkers(streamContent) // 默认 isStreaming=false

    // 期望：原文保留
    expect(result).toBe(streamContent)
    expect(result).toContain("REPORT_JSON")
  })
})

// ============================================================
// R3 边缘 case
// ============================================================
describe("R3 — 边缘 case", () => {
  it("流式 + 无 marker：原文返回", () => {
    const content = `# 普通标题\n\n普通段落，无研究报告 marker。`
    const result = stripMatchedResearchMarkers(content, { isStreaming: true })
    expect(result).toBe(content)
  })

  it("空字符串：原样返回", () => {
    expect(stripMatchedResearchMarkers("", { isStreaming: true })).toBe("")
    expect(stripMatchedResearchMarkers("", { isStreaming: false })).toBe("")
    expect(stripMatchedResearchMarkers("")).toBe("")
  })

  it("流式 + 仅含未闭合 V2 marker（无前置正文）：返回空字符串", () => {
    const content = `<!-- RESEARCH_REPORT_V2:{"schemaVersion":"2.0","title":"partial`
    const result = stripMatchedResearchMarkers(content, { isStreaming: true })
    expect(result).toBe("")
  })

  it("流式 + 正文 + 末尾未闭合 V2 marker：保留正文，剥离 marker", () => {
    const content = `# 研究\n\n正文段落 A\n\n正文段落 B\n\n<!-- RESEARCH_REPORT_V2:{"partial":`
    const result = stripMatchedResearchMarkers(content, { isStreaming: true })
    expect(result).toContain("# 研究")
    expect(result).toContain("正文段落 A")
    expect(result).toContain("正文段落 B")
    expect(result).not.toContain("RESEARCH_REPORT_V2")
    expect(result).not.toContain("<!--")
  })

  it("默认参数（无 options）等价于 isStreaming=false：保留未闭合 marker 原文", () => {
    const content = `<!-- RESEARCH_REPORT_V2:{"partial":`
    const result = stripMatchedResearchMarkers(content)
    expect(result).toBe(content)
  })
})
