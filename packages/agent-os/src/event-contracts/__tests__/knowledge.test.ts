/**
 * KB-0 Knowledge Evidence Plane 契约测试门禁
 *
 * 覆盖工单要求的 6 项测试门禁：
 * 1. 缺少 taskId / workflowRunId / tenantId 的请求必须 schema 校验失败。
 * 2. evidence locator 必须支持 page / image_region / video_timecode / design_token / component。
 * 3. allowUnverifiedSources 只能是 false。
 * 4. KnowledgeAnswerWithEvidence 必须能表达 grounded / insufficient_evidence /
 *    access_denied / approval_required / service_degraded。
 * 5. 所有契约对象必须携带 taskId / workflowRunId / tenantId / actor / auditTraceId。
 * 6. 查询类契约必须携带 policySnapshotId。
 */
import { describe, it, expect } from "vitest"

import {
  KnowledgeAssetIngestRequestSchema,
  KnowledgeQueryEnvelopeSchema,
  KnowledgeEvidenceLocatorSchema,
  KnowledgeAnswerWithEvidenceSchema,
  KnowledgeEvidenceReceiptSchema,
  KnowledgeIndexSnapshotSchema,
  KnowledgeEvaluationReportSchema,
} from "../knowledge"

const ACTOR = { type: "user", id: "u-1", roles: ["viewer"] } as const

function validIngest(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-1",
    actor: ACTOR,
    auditTraceId: "trace-1",
    asset: {
      kind: "document",
      source: "upload",
      contentDigest: "sha256:abc123",
      mimeType: "application/pdf",
      title: "产品手册",
      businessDomain: "product",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: {
      aclVersion: "1.0.0",
      principals: ["group-eng"],
    },
    ingestPolicy: {
      requestedBy: "u-1",
      scanProfile: "standard",
      publishMode: "auto_if_low_risk",
    },
    ...overrides,
  }
}

function validQuery(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-1",
    actor: ACTOR,
    auditTraceId: "trace-1",
    policySnapshotId: "policy-1",
    query: "主 CTA 应该使用什么颜色",
    purpose: "brand_validation",
    retrievalMode: "hybrid",
    evidenceRequirement: {
      minCitations: 1,
      freshnessPolicy: "prefer_latest",
      allowUnverifiedSources: false,
    },
    governance: {
      riskLevel: "low",
      approvalStatus: "not_required",
    },
    ...overrides,
  }
}

describe("KB-0 测试门禁 1：缺少治理强制字段的请求必须校验失败", () => {
  const requiredKeys = ["taskId", "workflowRunId", "tenantId"] as const

  for (const key of requiredKeys) {
    it(`KnowledgeAssetIngestRequest 缺少 ${key} 必须失败`, () => {
      const req = validIngest()
      delete (req as Record<string, unknown>)[key]
      const parsed = KnowledgeAssetIngestRequestSchema.safeParse(req)
      expect(parsed.success).toBe(false)
    })

    it(`KnowledgeQueryEnvelope 缺少 ${key} 必须失败`, () => {
      const req = validQuery()
      delete (req as Record<string, unknown>)[key]
      const parsed = KnowledgeQueryEnvelopeSchema.safeParse(req)
      expect(parsed.success).toBe(false)
    })
  }

  it("完整请求应通过校验", () => {
    expect(KnowledgeAssetIngestRequestSchema.safeParse(validIngest()).success).toBe(true)
    expect(KnowledgeQueryEnvelopeSchema.safeParse(validQuery()).success).toBe(true)
  })
})

describe("KB-0 测试门禁 2：evidence locator 五类定位", () => {
  const cases: Array<{ name: string; locator: unknown }> = [
    { name: "page", locator: { type: "page", page: 3 } },
    {
      name: "image_region",
      locator: { type: "image_region", region: [0, 0, 100, 100] },
    },
    {
      name: "video_timecode",
      locator: { type: "video_timecode", startMs: 1000, endMs: 5200 },
    },
    {
      name: "design_token",
      locator: { type: "design_token", tokenPath: "color.brand.primary" },
    },
    {
      name: "component",
      locator: { type: "component", componentId: "comp-cta" },
    },
  ]

  for (const c of cases) {
    it(`locator 支持 ${c.name}`, () => {
      expect(KnowledgeEvidenceLocatorSchema.safeParse(c.locator).success).toBe(true)
    })
  }

  it("video_timecode endMs < startMs 必须失败", () => {
    const bad = { type: "video_timecode", startMs: 5200, endMs: 1000 }
    expect(KnowledgeEvidenceLocatorSchema.safeParse(bad).success).toBe(false)
  })
})

describe("KB-0 测试门禁 3：allowUnverifiedSources 只能是 false", () => {
  it("false 通过", () => {
    expect(KnowledgeQueryEnvelopeSchema.safeParse(validQuery()).success).toBe(true)
  })

  it("true 必须失败", () => {
    const req = validQuery({
      evidenceRequirement: {
        minCitations: 1,
        freshnessPolicy: "prefer_latest",
        allowUnverifiedSources: true,
      },
    })
    expect(KnowledgeQueryEnvelopeSchema.safeParse(req).success).toBe(false)
  })

  it("缺失 allowUnverifiedSources 必须失败", () => {
    const req = validQuery({
      evidenceRequirement: {
        minCitations: 1,
        freshnessPolicy: "prefer_latest",
      },
    })
    expect(KnowledgeQueryEnvelopeSchema.safeParse(req).success).toBe(false)
  })
})

describe("KB-0 测试门禁 4：answerStatus 五态表达", () => {
  function answerWithStatus(status: string) {
    return {
      knowledgeQueryId: "q-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-1",
      actor: ACTOR,
      auditTraceId: "trace-1",
      policySnapshotId: "policy-1",
      answer: "answer",
      answerStatus: status,
      evidence: [],
      quality: {
        retrievalConfidence: 0.9,
        groundingStatus: "pass",
        freshnessStatus: "current",
      },
      executionEventIds: [],
      version: "1.0.0",
    }
  }

  const statuses = [
    "grounded",
    "insufficient_evidence",
    "access_denied",
    "approval_required",
    "service_degraded",
  ] as const

  for (const s of statuses) {
    it(`answerStatus 支持 ${s}`, () => {
      expect(
        KnowledgeAnswerWithEvidenceSchema.safeParse(answerWithStatus(s)).success,
      ).toBe(true)
    })
  }

  it("未知 answerStatus 必须失败", () => {
    expect(
      KnowledgeAnswerWithEvidenceSchema.safeParse(answerWithStatus("hallucinated"))
        .success,
    ).toBe(false)
  })
})

describe("KB-0 测试门禁 5：所有契约必须携带治理强制字段", () => {
  const governanceKeys = [
    "taskId",
    "workflowRunId",
    "tenantId",
    "actor",
    "auditTraceId",
  ] as const

  function evidenceItem() {
    return {
      assetVersionId: "av-1",
      derivativeId: "d-1",
      locator: { type: "page", page: 1 },
      sourceDigest: "sha256:src",
      aclDecisionId: "acl-1",
      relevanceScore: 0.8,
    }
  }

  function validAnswer() {
    return {
      knowledgeQueryId: "q-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-1",
      actor: ACTOR,
      auditTraceId: "trace-1",
      policySnapshotId: "policy-1",
      answer: "answer",
      answerStatus: "grounded",
      evidence: [evidenceItem()],
      quality: {
        retrievalConfidence: 0.9,
        groundingStatus: "pass",
        freshnessStatus: "current",
      },
      executionEventIds: ["evt-1"],
      version: "1.0.0",
    }
  }

  function validReceipt() {
    return {
      receiptId: "r-1",
      knowledgeQueryId: "q-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-1",
      actor: ACTOR,
      auditTraceId: "trace-1",
      policySnapshotId: "policy-1",
      indexSnapshotId: "snap-1",
      evidence: [evidenceItem()],
      answerStatus: "grounded",
      createdAt: "2026-08-14T00:00:00+08:00",
      version: "1.0.0",
    }
  }

  function validSnapshot() {
    return {
      indexSnapshotId: "snap-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-1",
      actor: ACTOR,
      auditTraceId: "trace-1",
      status: "active",
      assetVersionIds: ["av-1"],
      embeddingModelVersion: "1.0.0",
      chunkingPolicyVersion: "1.0.0",
      rankingPolicyVersion: "1.0.0",
      builtAt: "2026-08-14T00:00:00+08:00",
      version: "1.0.0",
    }
  }

  function validReport() {
    return {
      evaluationId: "ev-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-1",
      actor: ACTOR,
      auditTraceId: "trace-1",
      policySnapshotId: "policy-1",
      candidateIndexSnapshotId: "snap-c",
      baselineIndexSnapshotId: "snap-b",
      datasetVersion: "1.0.0",
      citationCoverage: 0.9,
      faithfulnessScore: 0.95,
      retrievalRelevance: 0.85,
      aclDenialAccuracy: 1,
      freshnessScore: 0.9,
      latencyMs: 120,
      costEstimate: 0.01,
      humanOverrideRate: 0.02,
      highRiskBlockRate: 0.99,
      status: "pass",
      version: "1.0.0",
    }
  }

  const objects: Array<{ name: string; build: () => Record<string, unknown>; schema: any }> = [
    {
      name: "KnowledgeAnswerWithEvidence",
      build: validAnswer,
      schema: KnowledgeAnswerWithEvidenceSchema,
    },
    {
      name: "KnowledgeEvidenceReceipt",
      build: validReceipt,
      schema: KnowledgeEvidenceReceiptSchema,
    },
    {
      name: "KnowledgeIndexSnapshot",
      build: validSnapshot,
      schema: KnowledgeIndexSnapshotSchema,
    },
    {
      name: "KnowledgeEvaluationReport",
      build: validReport,
      schema: KnowledgeEvaluationReportSchema,
    },
  ]

  for (const o of objects) {
    it(`${o.name} 完整对象应通过校验`, () => {
      expect(o.schema.safeParse(o.build()).success).toBe(true)
    })

    for (const key of governanceKeys) {
      it(`${o.name} 缺少 ${key} 必须失败`, () => {
        const obj = o.build()
        delete obj[key]
        expect(o.schema.safeParse(obj).success).toBe(false)
      })
    }
  }

  it("查询类契约 KnowledgeQueryEnvelope 缺少 policySnapshotId 必须失败", () => {
    const req = validQuery()
    delete (req as Record<string, unknown>)["policySnapshotId"]
    expect(KnowledgeQueryEnvelopeSchema.safeParse(req).success).toBe(false)
  })
})

describe("KB 四类资产 metadata 字段", () => {
  it("asset.metadata 可选，传入后通过校验", () => {
    const req = validIngest({
      asset: {
        ...validIngest().asset,
        kind: "image",
        metadata: { usage: "产品主图", copyright: "公司版权所有" },
      },
    })
    expect(KnowledgeAssetIngestRequestSchema.safeParse(req).success).toBe(true)
  })

  it("品牌设计系统 metadata 承载品牌 owner/适用产品线", () => {
    const req = validIngest({
      asset: {
        ...validIngest().asset,
        kind: "brand_design_system",
        metadata: { brandOwner: "品牌部", productLine: "全线产品", officialVersion: "1.0.0" },
      },
    })
    expect(KnowledgeAssetIngestRequestSchema.safeParse(req).success).toBe(true)
  })
})
