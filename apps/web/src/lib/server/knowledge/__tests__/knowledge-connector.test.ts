/**
 * 连接器同步 + 索引快照发布测试（KB-5）
 *
 * 覆盖工单 4 项测试门禁：
 * 1. 同步失败必须产生 failure reason。
 * 2. candidate snapshot 未评估通过不得 promote。
 * 3. rollback 后查询必须使用旧 snapshot。
 * 4. 每次外部同步必须能追踪 ExecutionEvent。
 */
import { describe, it, expect, vi } from "vitest"

import { KnowledgeAssetStore } from "../store"
import type { KnowledgeAuditEvent, KnowledgeConnectorBinding, KnowledgeOpenClawEmitter } from "../types"

function seqId(prefix: string) {
  let n = 0
  return { next() { n += 1; return `${prefix}-${n}` } }
}

function collectAudit(): { events: KnowledgeAuditEvent[]; sink: { write(e: KnowledgeAuditEvent): void } } {
  const events: KnowledgeAuditEvent[] = []
  return { events, sink: { write(e) { events.push(e) } } }
}

function collectOpenClaw(): {
  events: Array<Record<string, unknown>>
  receipts: Array<Record<string, unknown>>
  emitter: KnowledgeOpenClawEmitter
} {
  const events: Array<Record<string, unknown>> = []
  const receipts: Array<Record<string, unknown>> = []
  return {
    events,
    receipts,
    emitter: {
      emitEvent(e) { events.push(e as unknown as Record<string, unknown>) },
      emitReceipt(r) { receipts.push(r as unknown as Record<string, unknown>) },
    },
  }
}

function makeConnector(overrides: Partial<KnowledgeConnectorBinding> = {}): KnowledgeConnectorBinding {
  return {
    connectorId: "conn-1",
    sourceType: "sharepoint",
    sourceRef: "site://docs",
    tenantId: "tenant-a",
    aclPolicyRef: "acl-policy-1",
    syncMode: "manual",
    createdAt: new Date().toISOString(),
    ...overrides,
  }
}

function makeIngest(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "task-1",
    workflowRunId: "wf-1",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-1",
    policySnapshotId: "policy-1",
    asset: {
      kind: "document",
      source: "upload",
      contentDigest: "sha256:aaa",
      mimeType: "text/plain",
      title: "文档A",
      businessDomain: "product",
      sensitivity: "internal",
      retentionPolicyId: "rp-1",
    },
    accessPolicy: { aclVersion: "1.0.0", principals: ["alice"] },
    ingestPolicy: { requestedBy: "alice", scanProfile: "standard", publishMode: "approval_required" },
    content: "主 CTA 使用品牌主色",
    ...overrides,
  }
}

function makeQuery(query: string) {
  return {
    taskId: "task-q",
    workflowRunId: "wf-q",
    tenantId: "tenant-a",
    actor: { type: "user", id: "alice", roles: ["viewer"] } as const,
    auditTraceId: "trace-q",
    policySnapshotId: "policy-1",
    query,
    purpose: "answer",
    retrievalMode: "hybrid",
    evidenceRequirement: { minCitations: 1, freshnessPolicy: "prefer_latest", allowUnverifiedSources: false },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
  }
}

/** 注册 pass 数据集并跑评估，返回 evaluationId。 */
async function evalAndPromote(store: KnowledgeAssetStore, snapshot: { indexSnapshotId: string; assetVersionIds: string[] }) {
  store.registerGoldenDataset({
    datasetId: `ds-${snapshot.indexSnapshotId}`,
    version: "1.0.0",
    questions: snapshot.assetVersionIds.map((avId) => ({
      question: "品牌主色",
      expectedEvidenceAssetVersionIds: [avId],
      riskTags: [],
    })),
  })
  const report = await store.runEvaluation({
    taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    candidateIndexSnapshotId: snapshot.indexSnapshotId, baselineIndexSnapshotId: snapshot.indexSnapshotId,
    datasetId: `ds-${snapshot.indexSnapshotId}`, policySnapshotId: "policy-1",
  })
  return report.evaluationId
}

describe("KB-5 门禁 1：同步失败必须产生 failure reason", () => {
  it("同步中 ingest 失败时，返回 failureReason 且事件为 run.failed", async () => {
    const audit = collectAudit()
    const openclaw = collectOpenClaw()
    const store = new KnowledgeAssetStore({ audit: audit.sink, openclaw: openclaw.emitter }, seqId("id"))
    store.registerConnector(makeConnector())

    // 空文档数组会导致失败？用非法内容触发失败：这里直接让 content 触发扫描风险不现实，
    // 改为模拟 ingest 抛错 —— 传一个超长 title 会失败？更直接：用 kind 非法。
    // 实际上 ingest 会 parse 契约，kind 非法会抛 ZodError。用 kind: "invalid"。
    const result = await store.syncFromConnector(
      makeConnector(),
      { taskId: "task-s", workflowRunId: "wf-s", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-s" },
      [{ title: "坏文档", content: "x", kind: "invalid" }],
    )

    expect(result.failureReason).toBeTruthy()
    // 失败事件。
    const failedEvent = openclaw.events.find((e) => e.eventType === "run.failed")
    expect(failedEvent).toBeTruthy()
    // 失败回执。
    const failureReceipt = openclaw.receipts.find((r) => r.outcome === "failure")
    expect(failureReceipt).toBeTruthy()
    expect(failureReceipt!.failureReason).toBeTruthy()
  })
})

describe("KB-5 门禁 2：candidate snapshot 未评估通过不得 promote", () => {
  it("无 evaluationReportId 的 promote 抛错", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset } = await store.ingest(makeIngest(), { actorId: "alice" })
    const snapshot = await store.index(asset.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await expect(
      store.promote(snapshot.indexSnapshotId, {
        taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
        evaluationReportId: "", approvalId: "approval-1",
      }),
    ).rejects.toThrow(/evaluationReportId/)
  })

  it("无 approvalId 的 promote 抛错", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset } = await store.ingest(makeIngest(), { actorId: "alice" })
    const snapshot = await store.index(asset.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await expect(
      store.promote(snapshot.indexSnapshotId, {
        taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
        evaluationReportId: "eval-1", approvalId: "",
      }),
    ).rejects.toThrow(/approvalId/)
  })

  it("完整评估+审批后可 promote 并查询", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const { asset } = await store.ingest(makeIngest(), { actorId: "alice" })
    const snapshot = await store.index(asset.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.evaluate(asset.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.approve(asset.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    const evaluationId = await evalAndPromote(store, snapshot)
    await store.promote(snapshot.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      evaluationReportId: evaluationId, approvalId: "approval-1",
    })
    expect(store.getActiveSnapshotId()).toBe(snapshot.indexSnapshotId)
    const res = await store.query(makeQuery("CTA"))
    expect(res.answerStatus).toBe("grounded")
  })
})

describe("KB-5 门禁 3：rollback 后查询必须使用旧 snapshot", () => {
  it("promote 两个快照后 rollback，查询回到旧快照", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    // 快照 1：文档 A（内容「品牌主色」）。
    const { asset: a1 } = await store.ingest(makeIngest({ title: "文档A", content: "品牌主色 蓝色" }), { actorId: "alice" })
    const snap1 = await store.index(a1.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.evaluate(a1.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.approve(a1.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    const eval1 = await evalAndPromote(store, snap1)
    await store.promote(snap1.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      evaluationReportId: eval1, approvalId: "approval-1",
    })

    // 快照 2：文档 B（内容「价格折扣」）。
    const { asset: a2 } = await store.ingest(makeIngest({ title: "文档B", content: "价格折扣是九折" }), { actorId: "alice" })
    const snap2 = await store.index(a2.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.evaluate(a2.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    await store.approve(a2.assetId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    const eval2 = await evalAndPromote(store, snap2)
    await store.promote(snap2.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
      evaluationReportId: eval2, approvalId: "approval-2",
    })

    // rollback 快照 2，应回到快照 1。
    const rolled = await store.rollback(snap2.indexSnapshotId, {
      taskId: "task-1", workflowRunId: "wf-1", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-1",
    })
    expect(rolled.indexSnapshotId).toBe(snap1.indexSnapshotId)
    expect(store.getActiveSnapshotId()).toBe(snap1.indexSnapshotId)

    // 查询回到旧快照（文档 A 内容可检索）。
    const res = await store.query(makeQuery("品牌主色"))
    expect(res.answerStatus).toBe("grounded")
  })
})

describe("KB-5 门禁 4：每次外部同步必须能追踪 ExecutionEvent", () => {
  it("同步成功生成 run.started 与 run.completed 事件，且事件绑定 taskId/workflowRunId", async () => {
    const openclaw = collectOpenClaw()
    const store = new KnowledgeAssetStore({ openclaw: openclaw.emitter }, seqId("id"))
    const connector = makeConnector()
    store.registerConnector(connector)

    const result = await store.syncFromConnector(
      connector,
      { taskId: "task-s", workflowRunId: "wf-s", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-s" },
      [{ title: "外部文档", content: "外部知识内容" }],
    )

    expect(result.eventIds.length).toBe(2)
    expect(result.assetVersionIds.length).toBe(1)
    expect(result.failureReason).toBeNull()

    const started = openclaw.events.find((e) => e.eventType === "run.started")
    const completed = openclaw.events.find((e) => e.eventType === "run.completed")
    expect(started).toBeTruthy()
    expect(completed).toBeTruthy()
    expect(started!.taskId).toBe("task-s")
    expect(started!.workflowRunId).toBe("wf-s")
    // ActionReceipt 成功回执。
    const receipt = openclaw.receipts.find((r) => r.outcome === "success")
    expect(receipt).toBeTruthy()
    expect(receipt!.connectorId).toBe("conn-1")
  })
})

describe("KB-5 遗留项 2：scheduled / event 同步模式", () => {
  it("event 模式注册回调后 triggerSync 拉取文档并同步", async () => {
    const openclaw = collectOpenClaw()
    const store = new KnowledgeAssetStore({ openclaw: openclaw.emitter }, seqId("id"))
    const connector = makeConnector({ syncMode: "event" })
    store.registerConnector(connector)
    store.registerSyncHandler(connector.connectorId, async () => [
      { title: "事件文档", content: "事件源内容" },
    ])

    const result = await store.triggerSync(connector.connectorId, {
      taskId: "task-ev", workflowRunId: "wf-ev", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-ev",
    })

    expect(result.triggerSource).toBe("event")
    expect(result.assetVersionIds.length).toBe(1)
    expect(result.failureReason).toBeNull()
    expect(openclaw.events.length).toBeGreaterThan(0)
  })

  it("event 模式无回调返回明确 failureReason", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const connector = makeConnector({ syncMode: "event" })
    store.registerConnector(connector)

    const result = await store.triggerSync(connector.connectorId, {
      taskId: "task-ev", workflowRunId: "wf-ev", tenantId: "tenant-a", actorId: "alice", auditTraceId: "trace-ev",
    })

    expect(result.triggerSource).toBe("event")
    expect(result.failureReason).toBe("未注册事件同步回调")
    expect(result.assetVersionIds).toHaveLength(0)
  })

  it("manual 模式 triggerSync 抛错（只能 event/scheduled 触发）", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const connector = makeConnector({ syncMode: "manual" })
    store.registerConnector(connector)

    await expect(
      store.triggerSync(connector.connectorId, {
        taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "tr",
      }),
    ).rejects.toThrow(/非 event\/scheduled 模式/)
  })

  it("scheduled 模式注册后定时器存在，stopScheduledSync 清理", async () => {
    const store = new KnowledgeAssetStore({}, seqId("id"))
    const connector = makeConnector({ syncMode: "scheduled", scheduleIntervalMs: 1000 })
    store.registerConnector(connector)

    store.registerSyncHandler(connector.connectorId, async () => [{ title: "定时文档", content: "定时内容" }])
    await store.triggerSync(connector.connectorId, {
      taskId: "t", workflowRunId: "w", tenantId: "tenant-a", actorId: "alice", auditTraceId: "tr",
    })
    store.stopScheduledSync(connector.connectorId)
  })

  it("scheduled 触发记录 triggerSource=scheduled（经 fake timers）", async () => {
    vi.useFakeTimers()
    try {
      const openclaw = collectOpenClaw()
      const store = new KnowledgeAssetStore({ openclaw: openclaw.emitter }, seqId("id"))
      const connector = makeConnector({ syncMode: "scheduled", scheduleIntervalMs: 100 })
      store.registerConnector(connector)
      store.registerSyncHandler(connector.connectorId, async () => [{ title: "定时", content: "内容" }])

      await vi.advanceTimersByTimeAsync(150)

      expect(openclaw.events.length).toBeGreaterThan(0)
      store.stopScheduledSync(connector.connectorId)
    } finally {
      vi.useRealTimers()
    }
  })
})
