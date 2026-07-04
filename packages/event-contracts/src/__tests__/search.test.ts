/**
 * event-contracts/search.ts 独立契约测试（P1 #7）
 *
 * 覆盖 11 个 search schema：
 * - SearchEngineTypeSchema
 * - SearchRiskLevelSchema
 * - SearchFailureReasonSchema
 * - SearchTargetSchema
 * - SearchExecutionPlanSchema
 * - BrowserSessionProfileSchema
 * - SearchTaskEnvelopeSchema
 * - SearchActionReceiptSchema
 * - SearchEvidencePackSchema
 * - SearchExecutionSummarySchema
 * - SEARCH_CONTRACT_VERSION 常量
 *
 * 测试策略：合法反例 + 非法反例 + 边界值 + 版本号断言
 */
import { describe, it, expect } from "vitest"
import {
  SEARCH_CONTRACT_VERSION,
  SearchEngineTypeSchema,
  SearchFrontendPrimarySchema,
  SearchRiskLevelSchema,
  SearchFailureReasonSchema,
  SearchTargetSchema,
  SearchExecutionPlanSchema,
  BrowserSessionProfileSchema,
  SearchTaskEnvelopeSchema,
  SearchActionReceiptSchema,
  SearchEvidencePackSchema,
  SearchExecutionSummarySchema,
  // SEARCH-P2-#101：CF / Captcha 证据
  CaptchaEvidenceSchema,
} from "../search"

describe("search contract constants", () => {
  it("SEARCH_CONTRACT_VERSION = 1.0.0", () => {
    expect(SEARCH_CONTRACT_VERSION).toBe("1.0.0")
  })
})

describe("SearchEngineTypeSchema", () => {
  it("接受所有合法枚举", () => {
    ;["general", "academic", "news", "social", "internal"].forEach((v) => {
      expect(SearchEngineTypeSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝未知引擎类型", () => {
    expect(() => SearchEngineTypeSchema.parse("youtube")).toThrow()
    expect(() => SearchEngineTypeSchema.parse("")).toThrow()
  })
})

describe("SearchFrontendPrimarySchema（SEARCH-P2-#100）", () => {
  it("接受 4 个合法枚举", () => {
    ;["search", "deep_research", "model_committee", "step_by_step"].forEach((v) => {
      expect(SearchFrontendPrimarySchema.parse(v)).toBe(v)
    })
  })
  it("拒绝未知 primary", () => {
    expect(() => SearchFrontendPrimarySchema.parse("search_plus")).toThrow()
    expect(() => SearchFrontendPrimarySchema.parse("")).toThrow()
  })
})

describe("SearchRiskLevelSchema", () => {
  it("接受 L1/L2/L3/L4", () => {
    ;["L1_low", "L2_medium", "L3_high", "L4_critical"].forEach((v) => {
      expect(SearchRiskLevelSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝非枚举值", () => {
    expect(() => SearchRiskLevelSchema.parse("L5_extreme")).toThrow()
    expect(() => SearchRiskLevelSchema.parse("low")).toThrow()
  })
})

describe("SearchFailureReasonSchema", () => {
  it("接受所有 15 个失败原因（含 SEARCH-P2-#101 三个新增）", () => {
    const reasons = [
      "engine_unavailable",
      "rate_limited",
      "authentication_failed",
      "query_rejected",
      "timeout",
      "parse_failed",
      "browser_session_lost",
      "screenshot_failed",
      "approval_denied",
      "cancelled_by_user",
      "network_error",
      "content_policy_violation",
      // SEARCH-P2-#101：CF / Captcha / 浏览器进程失败
      "cloudflare_challenge",
      "captcha_required",
      "browser_session_failed",
    ]
    reasons.forEach((r) => expect(SearchFailureReasonSchema.parse(r)).toBe(r))
  })
  it("禁止泛化 unknown 作为失败原因（§14 业务语言翻译）", () => {
    expect(() => SearchFailureReasonSchema.parse("unknown")).toThrow()
    expect(() => SearchFailureReasonSchema.parse("")).toThrow()
  })
  it("拒绝非枚举字面（含 3 个新增也拒绝相似但不匹配的字面）", () => {
    expect(() => SearchFailureReasonSchema.parse("cloudflare")).toThrow()
    expect(() => SearchFailureReasonSchema.parse("captcha")).toThrow()
    expect(() => SearchFailureReasonSchema.parse("browser_session_lost_v2")).toThrow()
  })
})

// SEARCH-P2-#101：CF / Captcha / 浏览器会话失败 独立字面
describe("SearchFailureReasonSchema —— 3 个新字面（SEARCH-P2-#101）", () => {
  it("cloudflare_challenge 与 parse_failed 互不替代", () => {
    expect(SearchFailureReasonSchema.parse("cloudflare_challenge")).toBe("cloudflare_challenge")
    // CF challenge 不再落到通用 parse_failed —— 前端可差异化提示
  })
  it("captcha_required 与 cloudflare_challenge 互不替代", () => {
    expect(SearchFailureReasonSchema.parse("captcha_required")).toBe("captcha_required")
  })
  it("browser_session_failed 与 browser_session_lost 互不替代", () => {
    expect(SearchFailureReasonSchema.parse("browser_session_failed")).toBe("browser_session_failed")
    // 前者是进程拉起失败；后者是运行中丢失
  })
})

// SEARCH-P2-#101：L3 接管证据包 schema
describe("CaptchaEvidenceSchema", () => {
  it("空对象合法（4 个字段都 optional）", () => {
    expect(CaptchaEvidenceSchema.parse({})).toEqual({})
  })
  it("capturedHtmlBase64 接受 base64 字符串", () => {
    const htmlB64 = Buffer.from("<html><body>已通过</body></html>").toString("base64")
    const r = CaptchaEvidenceSchema.parse({ capturedHtmlBase64: htmlB64 })
    expect(r.capturedHtmlBase64).toBe(htmlB64)
  })
  it("capturedHtmlBase64 超 2_000_000 字符拒绝", () => {
    const tooBig = "a".repeat(2_000_001)
    expect(() => CaptchaEvidenceSchema.parse({ capturedHtmlBase64: tooBig })).toThrow()
  })
  it("note 接受 ≤500 字符", () => {
    expect(CaptchaEvidenceSchema.parse({ note: "已通过 Perplexity Pro 登录" }).note).toBe("已通过 Perplexity Pro 登录")
    expect(() => CaptchaEvidenceSchema.parse({ note: "a".repeat(501) })).toThrow()
  })
  it("finalUrl 必须是合法 URL", () => {
    expect(() => CaptchaEvidenceSchema.parse({ finalUrl: "not-a-url" })).toThrow()
    expect(CaptchaEvidenceSchema.parse({ finalUrl: "https://www.perplexity.ai/search/abc" }).finalUrl).toBe("https://www.perplexity.ai/search/abc")
  })
})

describe("SearchTargetSchema", () => {
  it("合法 query 通过", () => {
    const t = SearchTargetSchema.parse({ query: "ACME Corp 联系方式" })
    expect(t.query).toBe("ACME Corp 联系方式")
  })
  it("空 query 拒绝", () => {
    expect(() => SearchTargetSchema.parse({ query: "" })).toThrow()
  })
  it("可选字段允许省略", () => {
    const t = SearchTargetSchema.parse({ query: "x" })
    expect(t.allowedDomains).toBeUndefined()
    expect(t.maxResults).toBeUndefined()
  })
  it("locale/allowedDomains/depth 合法值通过", () => {
    const t = SearchTargetSchema.parse({
      query: "x",
      locale: "zh-CN",
      allowedDomains: ["acme.com"],
      depth: "deep",
    })
    expect(t.depth).toBe("deep")
  })
  it("depth 非法值拒绝", () => {
    expect(() => SearchTargetSchema.parse({ query: "x", depth: "thorough" })).toThrow()
  })
  it("maxResults 非负整数", () => {
    expect(() => SearchTargetSchema.parse({ query: "x", maxResults: -1 })).toThrow()
    const t = SearchTargetSchema.parse({ query: "x", maxResults: 0 })
    expect(t.maxResults).toBe(0)
  })
})

describe("SearchExecutionPlanSchema", () => {
  const validPlan = {
    stepIds: ["step-1", "step-2"],
    enginePriority: ["general" as const],
    requiresBrowser: false,
    requiresApproval: false,
    timeoutMs: 30000,
    allowFallback: true,
  }
  it("合法 plan 通过", () => {
    expect(() => SearchExecutionPlanSchema.parse(validPlan)).not.toThrow()
  })
  it("timeoutMs 必须正整数", () => {
    expect(() => SearchExecutionPlanSchema.parse({ ...validPlan, timeoutMs: 0 })).toThrow()
    expect(() => SearchExecutionPlanSchema.parse({ ...validPlan, timeoutMs: -1 })).toThrow()
  })
  it("enginePriority 元素必须是合法 SearchEngineType", () => {
    expect(() =>
      SearchExecutionPlanSchema.parse({ ...validPlan, enginePriority: ["unknown-engine"] }),
    ).toThrow()
  })
})

describe("BrowserSessionProfileSchema", () => {
  it("最小合法 profile 通过", () => {
    const p = BrowserSessionProfileSchema.parse({
      sessionId: "sess-1",
      isolated: true,
      javaScriptEnabled: true,
      allowedCookieDomains: [],
    })
    expect(p.sessionId).toBe("sess-1")
  })
  it("viewport 必须正整数宽高", () => {
    expect(() =>
      BrowserSessionProfileSchema.parse({
        sessionId: "s1",
        isolated: true,
        javaScriptEnabled: true,
        allowedCookieDomains: [],
        viewport: { width: 0, height: 600 },
      }),
    ).toThrow()
  })
})

describe("SearchTaskEnvelopeSchema", () => {
  const validEnvelope = {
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
  it("合法 envelope 通过", () => {
    expect(() => SearchTaskEnvelopeSchema.parse(validEnvelope)).not.toThrow()
  })
  it("idempotencyKey（P1 #6）可选字段允许省略", () => {
    const e = SearchTaskEnvelopeSchema.parse(validEnvelope)
    expect(e.idempotencyKey).toBeUndefined()
  })
  it("idempotencyKey 显式传入通过", () => {
    const e = SearchTaskEnvelopeSchema.parse({ ...validEnvelope, idempotencyKey: "idem-abc-123" })
    expect(e.idempotencyKey).toBe("idem-abc-123")
  })
  it("frontendPrimary（SEARCH-P2-#100）可选字段允许省略", () => {
    const e = SearchTaskEnvelopeSchema.parse(validEnvelope)
    expect(e.frontendPrimary).toBeUndefined()
  })
  it("frontendPrimary 显式传入合法枚举通过", () => {
    const e = SearchTaskEnvelopeSchema.parse({
      ...validEnvelope,
      frontendPrimary: "model_committee",
    })
    expect(e.frontendPrimary).toBe("model_committee")
  })
  it("frontendPrimary 非法值拒绝", () => {
    expect(() =>
      SearchTaskEnvelopeSchema.parse({ ...validEnvelope, frontendPrimary: "unknown" }),
    ).toThrow()
  })
  it("缺 taskId/traceId/workflowRunId 拒绝", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, taskId: "" })).toThrow()
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, traceId: undefined as never })).toThrow()
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, workflowRunId: "" })).toThrow()
  })
  it("approvalStatus 必须是合法枚举", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, approvalStatus: "weird" })).toThrow()
  })
  it("version 字段必填且非空", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, version: "" })).toThrow()
  })
})

describe("SearchActionReceiptSchema", () => {
  const validReceipt = {
    receiptId: "rcpt-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    engineType: "general" as const,
    outcome: "success" as const,
    executedAt: "2026-07-04T00:00:00.000Z",
    sourceUrls: ["https://example.com"],
    version: "1.0.0",
  }
  it("合法 receipt 通过", () => {
    expect(() => SearchActionReceiptSchema.parse(validReceipt)).not.toThrow()
  })
  it("outcome 非法值拒绝", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, outcome: "partial" })).toThrow()
  })
  it("failureReason 仅在 outcome=failure 时合法（schema 不强制二者绑定，仅断言枚举合法）", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, failureReason: "parse_failed" })).not.toThrow()
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, failureReason: "unknown" })).toThrow()
  })
  it("sourceUrls 元素必须是合法 URL", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, sourceUrls: ["not-a-url"] })).toThrow()
  })
  it("durationMs 必须非负整数", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, durationMs: -1 })).toThrow()
    const r = SearchActionReceiptSchema.parse({ ...validReceipt, durationMs: 0 })
    expect(r.durationMs).toBe(0)
  })
})

describe("SearchEvidencePackSchema", () => {
  const validPack = {
    evidencePackId: "evp-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    sourceUrls: ["https://example.com"],
    resultSnippets: [{ url: "https://example.com", title: "Example", snippet: "..." }],
    generatedAt: "2026-07-04T00:00:00.000Z",
    version: "1.0.0",
  }
  it("合法 pack 通过", () => {
    expect(() => SearchEvidencePackSchema.parse(validPack)).not.toThrow()
  })
  it("resultSnippets 缺 url/title/snippet 拒绝", () => {
    expect(() =>
      SearchEvidencePackSchema.parse({
        ...validPack,
        resultSnippets: [{ url: "https://example.com" }],
      }),
    ).toThrow()
  })
  it("screenshots / htmlSnapshots 可选且必须是 record<string,string>", () => {
    const p = SearchEvidencePackSchema.parse({
      ...validPack,
      screenshots: { "https://a.com": "base64abc" },
      htmlSnapshots: { "https://a.com": "<html/>" },
    })
    expect(p.screenshots?.["https://a.com"]).toBe("base64abc")
  })
})

describe("SearchExecutionSummarySchema", () => {
  const validSummary = {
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
  it("合法 summary 通过", () => {
    expect(() => SearchExecutionSummarySchema.parse(validSummary)).not.toThrow()
  })
  it("status 枚举: success/partial/failed/cancelled", () => {
    ;["success", "partial", "failed", "cancelled"].forEach((s) => {
      expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: s })).not.toThrow()
    })
    expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: "weird" })).toThrow()
  })
  it("evidencePackId 可选", () => {
    const s = SearchExecutionSummarySchema.parse({ ...validSummary, evidencePackId: "evp-1" })
    expect(s.evidencePackId).toBe("evp-1")
  })
  it("failureReason 仅在 status=failed/cancelled 时语义合法（schema 仅断言枚举合法）", () => {
    expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: "failed", failureReason: "rate_limited" })).not.toThrow()
  })
})

describe("search 契约兼容性", () => {
  it("所有 schema 共享 SEARCH_CONTRACT_VERSION", () => {
    const v = SEARCH_CONTRACT_VERSION
    const pack = {
      evidencePackId: "e1",
      taskId: "t1",
      workflowRunId: "r1",
      sourceUrls: ["https://x.com"],
      resultSnippets: [],
      generatedAt: "2026-07-04T00:00:00.000Z",
      version: v,
    }
    const summary = {
      summaryId: "s1",
      taskId: "t1",
      workflowRunId: "r1",
      traceId: "tr1",
      status: "success" as const,
      engineType: "general" as const,
      sourceUrls: [],
      message: "ok",
      startedAt: "2026-07-04T00:00:00.000Z",
      completedAt: "2026-07-04T00:00:01.000Z",
      version: v,
    }
    expect(SearchEvidencePackSchema.parse(pack).version).toBe(v)
    expect(SearchExecutionSummarySchema.parse(summary).version).toBe(v)
  })
})