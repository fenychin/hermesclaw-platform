/**
 * KnowledgeAssetStore 增删改查方法测试（KB-1 + 增删改查）
 *
 * - updateAssetMeta：写 knowledge.asset.update 审计；同步 currentVersion 的 sensitivity/aclVersion
 * - listAssetsFiltered：query/status/kind 过滤
 * - revoke 已存在，由既有测试覆盖；此处仅核验审计 riskLevel=high
 */
import { describe, it, expect } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent } from "../types"

function seqId(prefix: string) {
  let n = 0
  return {
    next() {
      n += 1
      return `${prefix}-${n}`
    },
  }
}

function collectAudit(): { events: KnowledgeAuditEvent[]; sink: { write(e: KnowledgeAuditEvent): void } } {
  const events: KnowledgeAuditEvent[] = []
  return {
    events,
    sink: { write(e) { events.push(e) } },
  }
}

async function ingestOne(store: KnowledgeAssetStore, title: string, sensitivity: "public" | "internal" | "confidential" | "restricted" = "internal") {
  const r = await store.ingest(
    {
      taskId: `t-${title}`,
      workflowRunId: "wf",
      tenantId: "tenant-a",
      actor: { type: "user", id: "alice", roles: ["admin"] },
      auditTraceId: `trace-${title}`,
      content: `${title} 的内容`,
      asset: {
        kind: "document",
        source: "upload",
        contentDigest: `sha:${title}`,
        mimeType: "text/plain",
        title,
        businessDomain: "product",
        sensitivity,
        retentionPolicyId: "rp",
        metadata: { source: "test" },
      },
      accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
      ingestPolicy: { requestedBy: "alice", scanProfile: "standard", publishMode: "approval_required" },
    },
    { actorId: "alice", workflowRunId: "wf" },
  )
  return r.asset
}

describe("KnowledgeAssetStore · 增删改查方法", () => {
  it("updateAssetMeta 写 knowledge.asset.update 审计，并更新字段", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))
    const asset = await ingestOne(store, "原标题")

    const updated = await store.updateAssetMeta(
      asset.assetId,
      { title: "新标题", sensitivity: "confidential", metadata: { extra: "ok" } },
      { tenantId: "tenant-a", actorId: "alice", workflowRunId: "wf", auditTraceId: "trace-u", taskId: "tu" },
    )
    expect(updated.title).toBe("新标题")
    expect(updated.sensitivity).toBe("confidential")
    expect(updated.metadata).toEqual({ source: "test", extra: "ok" })

    const evt = audit.events.find((e) => e.action === "knowledge.asset.update")
    expect(evt).toBeTruthy()
    expect(evt!.riskLevel).toBe("medium")
    expect((evt!.contextSnapshot as Record<string, unknown>).changes).toMatchObject({
      title: { from: "原标题", to: "新标题" },
    })
  })

  it("updateAssetMeta 跨租户拒绝", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const asset = await ingestOne(store, "私密资产")
    await expect(
      store.updateAssetMeta(
        asset.assetId,
        { title: "hijack" },
        { tenantId: "tenant-b", actorId: "x", workflowRunId: "wf", auditTraceId: "t", taskId: "tk" },
      ),
    ).rejects.toThrow(/跨租户/)
  })

  it("listAssetsFiltered 按 query/status/kind 过滤", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    await ingestOne(store, "产品手册", "internal")
    await ingestOne(store, "产品定价", "confidential")
    await ingestOne(store, "品牌色卡", "public")

    const all = store.listAssetsFiltered("tenant-a", {})
    expect(all.total).toBe(3)
    expect(all.items).toHaveLength(3)

    const byQ = store.listAssetsFiltered("tenant-a", { query: "产品" })
    expect(byQ.total).toBe(2)

    const byStatus = store.listAssetsFiltered("tenant-a", { status: "parsed" })
    expect(byStatus.total).toBe(3) // 所有新 ingest 都是 parsed

    const byKind = store.listAssetsFiltered("tenant-a", { kind: "image" })
    expect(byKind.total).toBe(0)

    const limited = store.listAssetsFiltered("tenant-a", { limit: 2 })
    expect(limited.items).toHaveLength(2)
    expect(limited.total).toBe(3)
  })

  it("listAssetsFiltered 跨租户隔离", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    await ingestOne(store, "A 资产")
    expect(store.listAssetsFiltered("tenant-b", {}).total).toBe(0)
  })

  it("revoke 写审计（riskLevel=high）并把资产置为 revoked", async () => {
    const audit = collectAudit()
    const store = new KnowledgeAssetStore({ audit: audit.sink }, seqId("id"))
    const asset = await ingestOne(store, "待撤销")

    const revoked = await store.revoke(asset.assetId, {
      tenantId: "tenant-a",
      actorId: "alice",
      workflowRunId: "wf",
      auditTraceId: "trace-r",
      taskId: "tr",
    })
    expect(revoked.status).toBe("revoked")

    const evt = audit.events.find((e) => e.action === "knowledge.asset.revoke")
    expect(evt).toBeTruthy()
    expect(evt!.riskLevel).toBe("high")
  })
})
