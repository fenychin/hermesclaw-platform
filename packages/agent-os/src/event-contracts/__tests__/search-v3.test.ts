/**
 * event-contracts/search.ts V3 扩展契约测试（SEARCH-V3-#C1/C2/C5/C6/C7）
 *
 * 覆盖新增 schema：
 * - SearchAccessModeSchema / SearchSourceKindSchema
 * - ContentQualitySchema
 * - ResearchBudgetSchema
 * - EngineAttemptSchema
 * - ResearchContextProjectionSchema / EvidenceContextItemSchema
 *
 * 向后兼容性红线：
 * - 旧 SearchTaskEnvelope（无 budget）仍可解析
 * - 旧 SearchActionReceipt（无 accessMode/cacheHit/contentQuality/attempt/engineId）仍可解析
 * - 旧 SearchEvidencePack.resultSnippets（无 sourceKind/accessMode/relevanceScore）仍可解析
 * - 旧 SearchExecutionSummary（无 budget/engineAttempts/degraded）仍可解析
 *
 * [长期红线] 标记的测试禁止删除或弱化断言。
 */
import { describe, it, expect } from "vitest"
import {
  SearchAccessModeSchema,
  SearchSourceKindSchema,
  ContentQualitySchema,
  ResearchBudgetSchema,
  EngineAttemptSchema,
  SearchTaskEnvelopeSchema,
  SearchActionReceiptSchema,
  SearchEvidencePackSchema,
  SearchExecutionSummarySchema,
} from "../search"
import {
  ResearchContextProjectionSchema,
  EvidenceContextItemSchema,
  RESEARCH_PROJECTION_VERSION,
} from "../research-projection"

// ─── SearchAccessModeSchema ─────────────────────────────────────────

describe("SearchAccessModeSchema（SEARCH-V3-#C1）", () => {
  it("接受 5 个合法枚举", () => {
    ;["public-page", "indexed-snippet", "official-api", "human-handoff", "unavailable"].forEach((v) => {
      expect(SearchAccessModeSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝非法值", () => {
    expect(() => SearchAccessModeSchema.parse("scraped")).toThrow()
    expect(() => SearchAccessModeSchema.parse("")).toThrow()
  })
})

// ─── SearchSourceKindSchema ─────────────────────────────────────────

describe("SearchSourceKindSchema（SEARCH-V3-#C1）", () => {
  it("接受 4 个合法枚举", () => {
    ;["page-content", "indexed-snippet", "official-api", "human-captured"].forEach((v) => {
      expect(SearchSourceKindSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝非法值", () => {
    expect(() => SearchSourceKindSchema.parse("unknown")).toThrow()
  })
})

// ─── ContentQualitySchema ───────────────────────────────────────────

describe("ContentQualitySchema（SEARCH-V3-#C2）", () => {
  const validQuality = {
    contentChars: 50000,
    readableChars: 12000,
    boilerplateRatio: 0.76,
    titlePresent: true,
    contentHash: "sha256:abc123",
    isLikelyBlockedPage: false,
  }
  it("合法 quality 通过", () => {
    expect(() => ContentQualitySchema.parse(validQuality)).not.toThrow()
  })
  it("boilerplateRatio 必须在 0-1 之间", () => {
    expect(() => ContentQualitySchema.parse({ ...validQuality, boilerplateRatio: 1.5 })).toThrow()
    expect(() => ContentQualitySchema.parse({ ...validQuality, boilerplateRatio: -0.1 })).toThrow()
    expect(() => ContentQualitySchema.parse({ ...validQuality, boilerplateRatio: 0 })).not.toThrow()
    expect(() => ContentQualitySchema.parse({ ...validQuality, boilerplateRatio: 1 })).not.toThrow()
  })
  it("contentChars/readableChars 必须非负整数", () => {
    expect(() => ContentQualitySchema.parse({ ...validQuality, contentChars: -1 })).toThrow()
    expect(() => ContentQualitySchema.parse({ ...validQuality, readableChars: -1 })).toThrow()
  })
  it("contentHash 必须非空", () => {
    expect(() => ContentQualitySchema.parse({ ...validQuality, contentHash: "" })).toThrow()
  })
  it("language 可选", () => {
    const q = ContentQualitySchema.parse({ ...validQuality, language: "zh-CN" })
    expect(q.language).toBe("zh-CN")
  })
})

// ─── ResearchBudgetSchema ───────────────────────────────────────────

describe("ResearchBudgetSchema（SEARCH-V3-#C5）", () => {
  const validBudget = {
    maxRounds: 3,
    maxQueriesPerRound: 3,
    maxResultsPerQuery: 5,
    maxSnippetChars: 1000,
    maxDecisionTokens: 1200,
    maxSynthesisTokens: 2500,
    maxTotalLlmTokens: 6000,
    maxConnectorCalls: 10,
    deadlineMs: 60000,
    cacheMode: "prefer-cache" as const,
  }
  it("合法 budget 通过", () => {
    expect(() => ResearchBudgetSchema.parse(validBudget)).not.toThrow()
  })
  it("[长期红线] maxRounds 上限 4（禁止超过）", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxRounds: 5 })).toThrow()
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxRounds: 4 })).not.toThrow()
  })
  it("maxRounds 允许 0（单次搜索）", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxRounds: 0 })).not.toThrow()
  })
  it("maxQueriesPerRound 上限 5", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxQueriesPerRound: 6 })).toThrow()
  })
  it("maxResultsPerQuery 上限 10", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxResultsPerQuery: 11 })).toThrow()
  })
  it("cacheMode 必须是合法枚举", () => {
    ;["prefer-cache", "network-only", "cache-only"].forEach((m) => {
      expect(() => ResearchBudgetSchema.parse({ ...validBudget, cacheMode: m })).not.toThrow()
    })
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, cacheMode: "auto" })).toThrow()
  })
  it("所有 token/connector 字段必须正整数", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxDecisionTokens: 0 })).toThrow()
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxTotalLlmTokens: -1 })).toThrow()
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, maxConnectorCalls: 0 })).toThrow()
  })
  it("deadlineMs 必须正整数", () => {
    expect(() => ResearchBudgetSchema.parse({ ...validBudget, deadlineMs: 0 })).toThrow()
  })
})

// ─── EngineAttemptSchema ───────────────────────────────────────────

describe("EngineAttemptSchema（SEARCH-V3-#C2）", () => {
  const validAttempt = {
    engineId: "static",
    engineType: "general" as const,
    attempt: 1,
    outcome: "success" as const,
    accessMode: "public-page" as const,
    cacheHit: false,
    durationMs: 350,
  }
  it("合法 attempt 通过", () => {
    expect(() => EngineAttemptSchema.parse(validAttempt)).not.toThrow()
  })
  it("attempt 必须正整数", () => {
    expect(() => EngineAttemptSchema.parse({ ...validAttempt, attempt: 0 })).toThrow()
  })
  it("failureReason 仅在 outcome=failure 时有意义（schema 不强制绑定）", () => {
    expect(() =>
      EngineAttemptSchema.parse({ ...validAttempt, outcome: "failure", failureReason: "captcha_required" }),
    ).not.toThrow()
  })
  it("contentQuality 可选", () => {
    const a = EngineAttemptSchema.parse({
      ...validAttempt,
      contentQuality: {
        contentChars: 1000,
        readableChars: 500,
        boilerplateRatio: 0.5,
        titlePresent: true,
        contentHash: "sha256:abc",
        isLikelyBlockedPage: false,
      },
    })
    expect(a.contentQuality?.readableChars).toBe(500)
  })
})

// ─── 向后兼容性红线 [长期红线] ─────────────────────────────────────

describe("向后兼容性 [长期红线]", () => {
  // 旧 SearchTaskEnvelope（无 budget 字段）
  const oldEnvelope = {
    taskId: "search-001",
    workflowRunId: "run-001",
    traceId: "trace-001",
    target: { query: "ACME" },
    plan: {
      stepIds: ["s1"],
      enginePriority: ["general" as const],
      requiresBrowser: false,
      requiresApproval: false,
      timeoutMs: 30000,
      allowFallback: true,
    },
    approvalStatus: "approved" as const,
    riskLevel: "L1_low" as const,
    engineType: "general" as const,
    version: "1.0.0",
  }
  it("[长期红线] 旧 SearchTaskEnvelope（无 budget）仍可解析", () => {
    const e = SearchTaskEnvelopeSchema.parse(oldEnvelope)
    expect(e.budget).toBeUndefined()
  })

  // 旧 SearchActionReceipt（无 accessMode/cacheHit/contentQuality/attempt/engineId）
  const oldReceipt = {
    receiptId: "rcpt-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    engineType: "general" as const,
    outcome: "success" as const,
    executedAt: "2026-07-04T00:00:00.000Z",
    sourceUrls: ["https://example.com"],
    version: "1.0.0",
  }
  it("[长期红线] 旧 SearchActionReceipt（无 V3 字段）仍可解析", () => {
    const r = SearchActionReceiptSchema.parse(oldReceipt)
    expect(r.accessMode).toBeUndefined()
    expect(r.cacheHit).toBeUndefined()
    expect(r.contentQuality).toBeUndefined()
    expect(r.attempt).toBeUndefined()
    expect(r.engineId).toBeUndefined()
  })

  it("[长期红线] 新 SearchActionReceipt 携带 V3 字段可解析", () => {
    const r = SearchActionReceiptSchema.parse({
      ...oldReceipt,
      accessMode: "public-page",
      cacheHit: true,
      attempt: 2,
      engineId: "playwright-stealth",
      contentQuality: {
        contentChars: 1000,
        readableChars: 500,
        boilerplateRatio: 0.5,
        titlePresent: true,
        contentHash: "sha256:abc",
        isLikelyBlockedPage: false,
      },
    })
    expect(r.accessMode).toBe("public-page")
    expect(r.cacheHit).toBe(true)
    expect(r.attempt).toBe(2)
  })

  // 旧 SearchEvidencePack.resultSnippets（无 sourceKind/accessMode/relevanceScore）
  const oldPack = {
    evidencePackId: "evp-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    sourceUrls: ["https://example.com"],
    resultSnippets: [{ url: "https://example.com", title: "Example", snippet: "..." }],
    generatedAt: "2026-07-04T00:00:00.000Z",
    version: "1.0.0",
  }
  it("[长期红线] 旧 SearchEvidencePack.resultSnippets（无 V3 字段）仍可解析", () => {
    const p = SearchEvidencePackSchema.parse(oldPack)
    expect(p.resultSnippets[0].sourceKind).toBeUndefined()
    expect(p.resultSnippets[0].accessMode).toBeUndefined()
    expect(p.resultSnippets[0].relevanceScore).toBeUndefined()
  })

  it("[长期红线] 新 SearchEvidencePack.resultSnippets 携带 V3 字段可解析", () => {
    const p = SearchEvidencePackSchema.parse({
      ...oldPack,
      resultSnippets: [{
        url: "https://example.com",
        title: "Example",
        snippet: "...",
        sourceKind: "indexed-snippet",
        accessMode: "indexed-snippet",
        relevanceScore: 0.85,
      }],
    })
    expect(p.resultSnippets[0].sourceKind).toBe("indexed-snippet")
    expect(p.resultSnippets[0].relevanceScore).toBe(0.85)
  })

  // 旧 SearchExecutionSummary（无 budget/engineAttempts/degraded）
  const oldSummary = {
    summaryId: "sum-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    traceId: "trace-1",
    status: "success" as const,
    engineType: "general" as const,
    sourceUrls: ["https://example.com"],
    message: "执行成功",
    startedAt: "2026-07-04T00:00:00.000Z",
    completedAt: "2026-07-04T00:00:01.000Z",
    version: "1.0.0",
  }
  it("[长期红线] 旧 SearchExecutionSummary（无 V3 字段）仍可解析", () => {
    const s = SearchExecutionSummarySchema.parse(oldSummary)
    expect(s.budget).toBeUndefined()
    expect(s.engineAttempts).toBeUndefined()
    expect(s.degraded).toBeUndefined()
  })

  it("[长期红线] 新 SearchExecutionSummary 携带 V3 字段可解析", () => {
    const s = SearchExecutionSummarySchema.parse({
      ...oldSummary,
      budget: { plannedTokens: 6000, actualTokens: 4200, connectorCalls: 3, cacheHits: 1 },
      engineAttempts: [{
        engineId: "static",
        engineType: "general",
        attempt: 1,
        outcome: "success",
        accessMode: "public-page",
        cacheHit: false,
        durationMs: 350,
      }],
      degraded: false,
    })
    expect(s.budget?.actualTokens).toBe(4200)
    expect(s.engineAttempts?.[0].engineId).toBe("static")
    expect(s.degraded).toBe(false)
  })
})

// ─── ResearchContextProjection ──────────────────────────────────────

describe("ResearchContextProjectionSchema（SEARCH-V3-#C7）", () => {
  it("RESEARCH_PROJECTION_VERSION = 1.0.0", () => {
    expect(RESEARCH_PROJECTION_VERSION).toBe("1.0.0")
  })
  const validProjection = {
    traceId: "trace-1",
    taskId: "task-1",
    workflowRunId: "run-1",
    status: "success" as const,
    engineAttempts: [{
      engineId: "static",
      outcome: "success" as const,
      durationMs: 350,
      cacheHit: false,
    }],
    evidence: [{
      evidenceId: "ev-1",
      url: "https://example.com",
      title: "Example",
      sourceKind: "page-content" as const,
      accessMode: "public-page" as const,
      excerpt: "正文摘录...",
      relevanceScore: 0.9,
      capturedAt: "2026-07-04T00:00:00.000Z",
    }],
    budget: {
      plannedTokens: 6000,
      actualTokens: 4200,
      connectorCalls: 3,
      cacheHits: 1,
    },
    approvalStatus: "not_required" as const,
    riskLevel: "low" as const,
    projectedAt: "2026-07-04T00:00:01.000Z",
    version: "1.0.0",
  }
  it("合法 projection 通过", () => {
    expect(() => ResearchContextProjectionSchema.parse(validProjection)).not.toThrow()
  })
  it("status 支持 4 个枚举", () => {
    ;["success", "partial", "failed", "degraded"].forEach((s) => {
      expect(() => ResearchContextProjectionSchema.parse({ ...validProjection, status: s })).not.toThrow()
    })
  })
  it("approvalStatus 支持 5 个枚举", () => {
    ;["not_required", "pending", "approved", "rejected", "expired"].forEach((s) => {
      expect(() => ResearchContextProjectionSchema.parse({ ...validProjection, approvalStatus: s })).not.toThrow()
    })
  })
  it("degradationNote 可选", () => {
    const p = ResearchContextProjectionSchema.parse({
      ...validProjection,
      status: "degraded",
      degradationNote: "LLM 不可用，返回结构化证据包",
    })
    expect(p.degradationNote).toContain("LLM")
  })
  it("relevanceScore 必须在 0-1", () => {
    expect(() =>
      EvidenceContextItemSchema.parse({
        ...validProjection.evidence[0],
        relevanceScore: 1.5,
      }),
    ).toThrow()
  })
})

// ─── 契约关联完整性（TaskEnvelope → Event → Receipt → Summary）────────

describe("契约关联完整性 [长期红线]", () => {
  it("TaskEnvelope.taskId = Receipt.taskId = Summary.taskId（同一任务链路）", () => {
    const taskId = "search-link-001"
    const workflowRunId = "run-link-001"
    const traceId = "trace-link-001"

    const envelope = SearchTaskEnvelopeSchema.parse({
      taskId,
      workflowRunId,
      traceId,
      target: { query: "test" },
      plan: {
        stepIds: ["s1"],
        enginePriority: ["general"],
        requiresBrowser: false,
        requiresApproval: false,
        timeoutMs: 30000,
        allowFallback: true,
      },
      approvalStatus: "approved",
      riskLevel: "L1_low",
      engineType: "general",
      version: "1.0.0",
    })

    const receipt = SearchActionReceiptSchema.parse({
      receiptId: "rcpt-link-1",
      taskId: envelope.taskId,
      workflowRunId: envelope.workflowRunId,
      engineType: "general",
      outcome: "success",
      executedAt: "2026-07-04T00:00:00.000Z",
      sourceUrls: ["https://example.com"],
      version: "1.0.0",
      accessMode: "public-page",
      cacheHit: false,
      attempt: 1,
      engineId: "static",
    })

    const summary = SearchExecutionSummarySchema.parse({
      summaryId: "sum-link-1",
      taskId: envelope.taskId,
      workflowRunId: receipt.workflowRunId,
      traceId: envelope.traceId,
      status: "success",
      engineType: "general",
      sourceUrls: receipt.sourceUrls,
      message: "ok",
      startedAt: "2026-07-04T00:00:00.000Z",
      completedAt: "2026-07-04T00:00:01.000Z",
      version: "1.0.0",
      engineAttempts: [{
        engineId: receipt.engineId!,
        engineType: "general",
        attempt: receipt.attempt!,
        outcome: "success",
        accessMode: receipt.accessMode!,
        cacheHit: false,
        durationMs: 350,
      }],
    })

    expect(envelope.taskId).toBe(taskId)
    expect(receipt.taskId).toBe(envelope.taskId)
    expect(summary.taskId).toBe(receipt.taskId)
    expect(summary.traceId).toBe(envelope.traceId)
    expect(summary.engineAttempts?.[0].engineId).toBe(receipt.engineId)
  })
})
