/**
 * Research Projection Builder — 单元测试（SEARCH-V3-#C7）
 *
 * 测试范围：
 * 1. formatEvidenceContextForLlm（纯函数，无需 mock）
 *    - 空证据返回空字符串
 *    - 区分 page-content 与 indexed-snippet
 *    - excerpt 上限
 *    - 包含 traceId / 状态 / 降级说明
 *    - 引用规则提示
 * 2. buildResearchProjection（需 mock prisma）
 *    - SearchTask 不存在时返回 null
 *    - 成功构建投影
 *    - receipts 为空时 engineAttempts 为空
 *    - evidence 为空时 evidence 数组为空
 *    - 状态推断（succeeded / failed / partial / degraded）
 *    - approvalStatus 映射
 *    - riskLevel 映射
 *    - excerpt 超长时截断
 *    - URL 去重
 *    - 最多 MAX_EVIDENCE_ITEMS 条证据
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  formatEvidenceContextForLlm,
  buildResearchProjection,
} from "../research-projection-builder"
import type { ResearchContextProjection } from "@orrix/agent-os/event-contracts"

// ─── Mock prisma ────────────────────────────────────────────────────────

vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchTask: {
      findFirst: vi.fn(),
    },
    searchActionReceipt: {
      findMany: vi.fn(),
    },
    searchEvidenceRecord: {
      findFirst: vi.fn(),
    },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}))

import { prisma } from "@/lib/prisma"

// ─── 测试数据工厂 ────────────────────────────────────────────────────────

function makeProjection(overrides: Partial<ResearchContextProjection> = {}): ResearchContextProjection {
  return {
    traceId: "trace-test-001",
    taskId: "search-test-001",
    workflowRunId: "run-test-001",
    status: "success",
    engineAttempts: [
      { engineId: "static-fast-path", outcome: "success", durationMs: 500, cacheHit: false },
    ],
    evidence: [
      {
        evidenceId: "ev-1",
        url: "https://example.com/article",
        title: "测试文章",
        sourceKind: "page-content",
        accessMode: "public-page",
        excerpt: "这是测试摘录",
        relevanceScore: 0.9,
        capturedAt: "2026-07-11T00:00:00.000Z",
      },
    ],
    budget: { plannedTokens: 0, actualTokens: 0, connectorCalls: 1, cacheHits: 0 },
    approvalStatus: "not_required",
    riskLevel: "low",
    projectedAt: "2026-07-11T00:00:00.000Z",
    version: "1.0.0",
    ...overrides,
  }
}

// ─── formatEvidenceContextForLlm 测试 ──────────────────────────────────

describe("Research Projection Builder — formatEvidenceContextForLlm", () => {
  it("空证据返回空字符串", () => {
    const projection = makeProjection({ evidence: [] })
    expect(formatEvidenceContextForLlm(projection)).toBe("")
  })

  it("包含 traceId 和状态", () => {
    const projection = makeProjection()
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("trace-test-001")
    expect(text).toContain("success")
  })

  it("区分 page-content 与 indexed-snippet", () => {
    const projection = makeProjection({
      evidence: [
        {
          evidenceId: "ev-1",
          url: "https://example.com/a",
          title: "正文",
          sourceKind: "page-content",
          accessMode: "public-page",
          excerpt: "已抓取正文内容",
          relevanceScore: 0.9,
          capturedAt: "2026-07-11T00:00:00.000Z",
        },
        {
          evidenceId: "ev-2",
          url: "https://example.com/b",
          title: "摘要",
          sourceKind: "indexed-snippet",
          accessMode: "indexed-snippet",
          excerpt: "搜索引擎摘要",
          relevanceScore: 0.5,
          capturedAt: "2026-07-11T00:00:00.000Z",
        },
      ],
    })
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("[已抓取正文]")
    expect(text).toContain("[索引摘要]")
  })

  it("包含降级说明", () => {
    const projection = makeProjection({ degradationNote: "搜索引擎超时" })
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("搜索引擎超时")
  })

  it("包含引用规则提示", () => {
    const projection = makeProjection()
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("引用规则")
    expect(text).toContain("不得虚构未列出的 URL")
  })

  it("包含 official-api 类型", () => {
    const projection = makeProjection({
      evidence: [
        {
          evidenceId: "ev-1",
          url: "https://api.example.com",
          title: "API 数据",
          sourceKind: "official-api",
          accessMode: "official-api",
          excerpt: "API 返回数据",
          relevanceScore: 0.95,
          capturedAt: "2026-07-11T00:00:00.000Z",
        },
      ],
    })
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("[官方API]")
  })

  it("包含 human-captured 类型", () => {
    const projection = makeProjection({
      evidence: [
        {
          evidenceId: "ev-1",
          url: "https://example.com/captured",
          title: "人工捕获",
          sourceKind: "human-captured",
          accessMode: "human-handoff",
          excerpt: "人工回填内容",
          relevanceScore: 0.8,
          capturedAt: "2026-07-11T00:00:00.000Z",
        },
      ],
    })
    const text = formatEvidenceContextForLlm(projection)
    expect(text).toContain("[人工捕获]")
  })
})

// ─── buildResearchProjection 测试 ───────────────────────────────────────

describe("Research Projection Builder — buildResearchProjection", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("SearchTask 不存在时返回 null", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue(null)

    const result = await buildResearchProjection({
      taskId: "nonexistent",
      workspaceId: "ws-1",
    })

    expect(result.projection).toBeNull()
    expect(result.error).toBe("SearchTask not found")
  })

  it("成功构建投影 — succeeded 状态", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-1",
      taskId: "search-001",
      workflowRunId: "run-001",
      traceId: "trace-001",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([
      {
        engineId: "static-fast-path",
        engineType: "general",
        outcome: "success",
        durationMs: 500,
        failureReason: null,
        cacheHit: false,
        accessMode: "public-page",
        attempt: 1,
      },
    ] as never)

    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com/article"]),
      resultSnippets: JSON.stringify([
        {
          url: "https://example.com/article",
          title: "测试文章",
          snippet: "这是测试摘录",
          sourceKind: "page-content",
          accessMode: "public-page",
          relevanceScore: 0.9,
        },
      ]),
      generatedAt: new Date("2026-07-11T00:00:00.000Z"),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-001",
      workspaceId: "ws-1",
    })

    expect(result.projection).not.toBeNull()
    expect(result.projection!.status).toBe("success")
    expect(result.projection!.taskId).toBe("search-001")
    expect(result.projection!.traceId).toBe("trace-001")
    expect(result.projection!.riskLevel).toBe("low")
    expect(result.projection!.approvalStatus).toBe("approved")
    expect(result.projection!.engineAttempts).toHaveLength(1)
    expect(result.projection!.evidence).toHaveLength(1)
    expect(result.projection!.evidence[0].sourceKind).toBe("page-content")
    expect(result.projection!.evidence[0].accessMode).toBe("public-page")
  })

  it("failed 状态 → status=failed", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-2",
      taskId: "search-002",
      workflowRunId: "run-002",
      traceId: "trace-002",
      riskLevel: "L2_medium",
      approvalStatus: "approved",
      executionStatus: "failed",
      engineType: "general",
      lastFailureReason: "network_error",
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue(null as never)

    const result = await buildResearchProjection({
      taskId: "search-002",
      workspaceId: "ws-1",
    })

    expect(result.projection).not.toBeNull()
    expect(result.projection!.status).toBe("failed")
    expect(result.projection!.degradationNote).toBe("network_error")
    expect(result.projection!.evidence).toHaveLength(0)
  })

  it("succeeded 但无 evidence → status=partial", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-3",
      taskId: "search-003",
      workflowRunId: "run-003",
      traceId: "trace-003",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue(null as never)

    const result = await buildResearchProjection({
      taskId: "search-003",
      workspaceId: "ws-1",
    })

    expect(result.projection).not.toBeNull()
    expect(result.projection!.status).toBe("partial")
  })

  it("approvalStatus 映射 — pending", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-4",
      taskId: "search-004",
      workflowRunId: "run-004",
      traceId: "trace-004",
      riskLevel: "L3_high",
      approvalStatus: "pending",
      executionStatus: "succeeded",
      engineType: "social",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com"]),
      resultSnippets: JSON.stringify([
        { url: "https://example.com", title: "X", snippet: "Y", sourceKind: "indexed-snippet", accessMode: "indexed-snippet" },
      ]),
      generatedAt: new Date(),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-004",
      workspaceId: "ws-1",
    })

    expect(result.projection!.approvalStatus).toBe("pending")
    expect(result.projection!.riskLevel).toBe("high")
  })

  it("approvalStatus 映射 — expired", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-5",
      taskId: "search-005",
      workflowRunId: "run-005",
      traceId: "trace-005",
      riskLevel: "L4_critical",
      approvalStatus: "expired",
      executionStatus: "failed",
      engineType: "social",
      lastFailureReason: "captcha_timeout",
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue(null as never)

    const result = await buildResearchProjection({
      taskId: "search-005",
      workspaceId: "ws-1",
    })

    expect(result.projection!.approvalStatus).toBe("expired")
    expect(result.projection!.riskLevel).toBe("critical")
  })

  it("excerpt 超长时截断到 1000 字符", async () => {
    const longExcerpt = "A".repeat(2000)
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-6",
      taskId: "search-006",
      workflowRunId: "run-006",
      traceId: "trace-006",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com/long"]),
      resultSnippets: JSON.stringify([
        { url: "https://example.com/long", title: "长文", snippet: longExcerpt, sourceKind: "page-content", accessMode: "public-page" },
      ]),
      generatedAt: new Date(),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-006",
      workspaceId: "ws-1",
    })

    expect(result.projection!.evidence[0].excerpt.length).toBe(1000)
  })

  it("URL 去重 — 相同 URL 只保留一条", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-7",
      taskId: "search-007",
      workflowRunId: "run-007",
      traceId: "trace-007",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com/dup"]),
      resultSnippets: JSON.stringify([
        { url: "https://example.com/dup", title: "第一条", snippet: "内容1", sourceKind: "page-content", accessMode: "public-page" },
        { url: "https://example.com/dup", title: "第二条", snippet: "内容2", sourceKind: "indexed-snippet", accessMode: "indexed-snippet" },
        { url: "https://example.com/other", title: "第三条", snippet: "内容3", sourceKind: "page-content", accessMode: "public-page" },
      ]),
      generatedAt: new Date(),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-007",
      workspaceId: "ws-1",
    })

    expect(result.projection!.evidence).toHaveLength(2)
    expect(result.projection!.evidence[0].url).toBe("https://example.com/dup")
    expect(result.projection!.evidence[1].url).toBe("https://example.com/other")
  })

  it("snippets 为空但 sourceUrls 非空 → 用 URL 作为最小证据", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-8",
      taskId: "search-008",
      workflowRunId: "run-008",
      traceId: "trace-008",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com/url1", "https://example.com/url2"]),
      resultSnippets: JSON.stringify([]),
      generatedAt: new Date(),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-008",
      workspaceId: "ws-1",
    })

    expect(result.projection!.evidence).toHaveLength(2)
    expect(result.projection!.evidence[0].excerpt).toContain("无摘要")
    expect(result.projection!.evidence[0].sourceKind).toBe("indexed-snippet")
    expect(result.projection!.evidence[0].relevanceScore).toBe(0.3)
  })

  it("cacheHit 标记 → budget.cacheHits 正确统计", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-9",
      taskId: "search-009",
      workflowRunId: "run-009",
      traceId: "trace-009",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([
      { engineId: "multi-search", engineType: "general", outcome: "success", durationMs: 100, failureReason: null, cacheHit: true, accessMode: "indexed-snippet", attempt: 1 },
      { engineId: "static-fast-path", engineType: "general", outcome: "success", durationMs: 500, failureReason: null, cacheHit: false, accessMode: "public-page", attempt: 2 },
      { engineId: "playwright", engineType: "general", outcome: "failure", durationMs: 3000, failureReason: "timeout", cacheHit: false, accessMode: null, attempt: 3 },
    ] as never)

    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue(null as never)

    const result = await buildResearchProjection({
      taskId: "search-009",
      workspaceId: "ws-1",
    })

    expect(result.projection!.budget.cacheHits).toBe(1)
    expect(result.projection!.budget.connectorCalls).toBe(2) // 非 cacheHit 的
    expect(result.projection!.engineAttempts).toHaveLength(3)
    expect(result.projection!.engineAttempts[2].outcome).toBe("failure")
    expect(result.projection!.engineAttempts[2].failureReason).toBe("timeout")
  })

  it("relevanceScore 越界时 clamp 到 0-1", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockResolvedValue({
      id: "task-db-10",
      taskId: "search-010",
      workflowRunId: "run-010",
      traceId: "trace-010",
      riskLevel: "L1_low",
      approvalStatus: "approved",
      executionStatus: "succeeded",
      engineType: "general",
      lastFailureReason: null,
    } as never)

    vi.mocked(prisma.searchActionReceipt.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.searchEvidenceRecord.findFirst).mockResolvedValue({
      sourceUrls: JSON.stringify(["https://example.com"]),
      resultSnippets: JSON.stringify([
        { url: "https://example.com", title: "过高", snippet: "X", relevanceScore: 1.5 },
        { url: "https://example.com/2", title: "过低", snippet: "Y", relevanceScore: -0.3 },
      ]),
      generatedAt: new Date(),
    } as never)

    const result = await buildResearchProjection({
      taskId: "search-010",
      workspaceId: "ws-1",
    })

    expect(result.projection!.evidence[0].relevanceScore).toBe(1)
    expect(result.projection!.evidence[1].relevanceScore).toBe(0)
  })

  it("数据库异常 → 返回 null + error，不抛出", async () => {
    vi.mocked(prisma.searchTask.findFirst).mockRejectedValue(new Error("DB connection failed"))

    const result = await buildResearchProjection({
      taskId: "search-error",
      workspaceId: "ws-1",
    })

    expect(result.projection).toBeNull()
    expect(result.error).toContain("DB connection failed")
  })
})
