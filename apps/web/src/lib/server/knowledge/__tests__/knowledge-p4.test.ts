/**
 * P4 知识本体与合规核查单测
 *
 * 覆盖：
 * 1. 合规扫描：合同风险条款关键词 → riskFlags（compliance:*）；
 * 2. docType 契约：枚举校验 + 类型化元数据 schema（合同/会议纪要/底稿）；
 * 3. 保留期：策略解析与兜底；
 * 4. applyRetentionDeprecation：内存态同步弃用（不物理删除）。
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import { KnowledgeDocTypeSchema, KNOWLEDGE_DOC_META_SCHEMAS, KnowledgeContractMetaSchema } from "@orrix/agent-os/event-contracts"
import { resolveRetentionDays, KNOWLEDGE_RETENTION_FALLBACK_DAYS } from "../retention"
import type { KnowledgeAuditEvent } from "../types"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit() {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e: KnowledgeAuditEvent) { events.push(e) } } }
}

function makeIngest(content: string, overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-1",
    asset: {
      kind: "document",
      source: "upload" as const,
      contentDigest: "sha256:p4",
      mimeType: "text/plain",
      title: "合同资产",
      businessDomain: "contract",
      sensitivity: "internal" as const,
      retentionPolicyId: "contract-retention",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: { requestedBy: "alice", scanProfile: "standard" as const, publishMode: "approval_required" as const },
    content,
    ...overrides,
  }
}

describe("P4 合规扫描（确定性规则）", () => {
  it("合同风险条款命中 → riskFlags 携带 compliance:* 标记", async () => {
    const { sink } = collectAudit()
    const store = new KnowledgeAssetStore({ audit: sink }, seqId("id"))
    const { version } = await store.ingest(
      makeIngest("本合同期满后自动续约一年，甲方有权单方解除。") as never,
    )
    expect(version.riskFlags).toContain("compliance:自动续约")
    expect(version.riskFlags).toContain("compliance:单方解除")
  })

  it("正常内容不产生合规标记", async () => {
    const { sink } = collectAudit()
    const store = new KnowledgeAssetStore({ audit: sink }, seqId("id"))
    const { version } = await store.ingest(makeIngest("常规产品规格说明，无特殊条款。") as never)
    expect(version.riskFlags.filter((f) => f.startsWith("compliance:"))).toHaveLength(0)
  })
})

describe("P4 docType 契约", () => {
  it("docType 枚举校验", () => {
    expect(KnowledgeDocTypeSchema.safeParse("contract").success).toBe(true)
    expect(KnowledgeDocTypeSchema.safeParse("meeting_minutes").success).toBe(true)
    expect(KnowledgeDocTypeSchema.safeParse("working_paper").success).toBe(true)
    expect(KnowledgeDocTypeSchema.safeParse("unknown-type").success).toBe(false)
  })

  it("合同元数据 schema：合法通过、非法拒绝", () => {
    expect(
      KnowledgeContractMetaSchema.safeParse({ counterparty: "ACME Ltd", amount: 12000, currency: "USD" }).success,
    ).toBe(true)
    expect(
      KnowledgeContractMetaSchema.safeParse({ amount: -5 }).success,
    ).toBe(false)
  })

  it("docType → 元数据 schema 映射齐全", () => {
    expect(KNOWLEDGE_DOC_META_SCHEMAS.contract).toBeDefined()
    expect(KNOWLEDGE_DOC_META_SCHEMAS.meeting_minutes).toBeDefined()
    expect(KNOWLEDGE_DOC_META_SCHEMAS.working_paper).toBeDefined()
    expect(KNOWLEDGE_DOC_META_SCHEMAS.general).toBeUndefined()
  })
})

describe("P4 保留期", () => {
  it("策略解析与兜底", () => {
    expect(resolveRetentionDays("contract-retention")).toBe(1095)
    expect(resolveRetentionDays("default-retention")).toBe(365)
    expect(resolveRetentionDays("unregistered-policy")).toBe(KNOWLEDGE_RETENTION_FALLBACK_DAYS)
  })

  it("applyRetentionDeprecation：内存同步弃用且可重复调用幂等", async () => {
    const { sink } = collectAudit()
    const store = new KnowledgeAssetStore({ audit: sink }, seqId("id"))
    const { asset } = await store.ingest(makeIngest("常规内容。") as never)
    expect(store.applyRetentionDeprecation("tenant-a", [asset.assetId])).toBe(1)
    const after = store.getAsset(asset.assetId, "tenant-a")
    expect(after?.status).toBe("deprecated")
    // 幂等：再次执行为 0
    expect(store.applyRetentionDeprecation("tenant-a", [asset.assetId])).toBe(0)
    // 跨租户隔离：错误租户不动
    expect(store.applyRetentionDeprecation("tenant-b", [asset.assetId])).toBe(0)
  })
})
