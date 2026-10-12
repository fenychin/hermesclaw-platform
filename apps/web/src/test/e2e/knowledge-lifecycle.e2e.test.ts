// @vitest-environment node
/**
 * 知识中心端到端闭环测试（KB 生命周期 + CRUD + 对话慢道关联 + 租户隔离 + 审计）
 *
 * 审查目标（对应"知识中心前后端数据链路闭环"审查）：
 *   1. 生命周期闭环：上传登记 → 一键激活(index→evaluate→approve→eval→promote) → 可检索
 *      （未激活前 fail-closed：service_degraded / insufficient_evidence，不编造证据）
 *   2. CRUD 闭环：GET 列表过滤/分页 + GET/PATCH/DELETE 单条（软撤销）
 *   3. 对话关联：chat 慢道管线(runSlowLanePipeline)消费同一 store 的证据 → evidenceBlock 注入；
 *      慢道查询记录回流 GET /api/knowledge/queries（知识中心"证据与评估"视图数据源）
 *   4. 空租户降级：另一 workspace 慢道查询 → evidenceBlock=null（chat 不注入、不编造）
 *   5. 多租户隔离：跨 workspace 读/改/删资产全部拒绝
 *   6. 审计闭环：knowledge.asset.update / revoke 事件落 AuditLog（traceId 可查）
 *
 * 测试策略（对齐 mvp-routes-smoke 模式）：
 *   - 直接 import route handler，用 new Request() 构造标准 fetch Request 发起真实调用
 *   - x-workspace-id header 注入 workspace；setup.ts 已 mock auth() 为 ADMIN（user-e2e-123）
 *   - DB 真实连接（DATABASE_URL_TEST），无 DB 时整套跳过
 *   - chat 侧只调 runSlowLanePipeline（确定性代码，零 LLM），与 chat-route-service 同入口
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"

// Mock server-only 以避免 Cannot find package 'server-only' 错误
vi.mock("server-only", () => ({}))

import { prisma } from "@/lib/prisma"

// ==============================
// 路由 handler 直接 import（真实 HTTP 语义，非函数直调）
// ==============================
import { POST as assetsPOST, GET as assetsGET } from "@/app/api/knowledge/assets/route"
import {
  GET as assetGET,
  PATCH as assetPATCH,
  DELETE as assetDELETE,
} from "@/app/api/knowledge/assets/[id]/route"
import { POST as activatePOST } from "@/app/api/knowledge/index-snapshots/route"
import { POST as queryPOST } from "@/app/api/knowledge/query/route"
import { GET as queriesGET } from "@/app/api/knowledge/queries/route"
// chat 慢道管线（与 chat-route-service.ts L291 同入口，确定性代码零 LLM）
import { runSlowLanePipeline } from "@/lib/server/chat/slow-lane-pipeline"

const TEST_USER_ID = "user-e2e-123" // 与 setup.ts mock auth().user.id 对齐
// actorFromSession() 返回 email（audit.ts L130）
const TEST_ACTOR = "e2e-admin@hermesclaw.ai"
const RUN = Date.now()
const WS_A = `ws-kb-e2e-a-${RUN}` // 主 workspace（完整生命周期）
const WS_B = `ws-kb-e2e-b-${RUN}` // 租户隔离对照 workspace（空库）

let assetIdA = "" // 生命周期资产（激活后可检索）
let assetIdB = "" // CRUD 资产（软撤销验证）
let indexSnapshotId = ""

// ==============================
// 工具：构造带 x-workspace-id 的真实 Request
// ==============================
function makeRequest(
  url: string,
  method: "POST" | "GET" | "PATCH" | "DELETE",
  workspaceId: string,
  body?: unknown,
): Request {
  const init: RequestInit = {
    method,
    headers: {
      "content-type": "application/json",
      "x-workspace-id": workspaceId,
    },
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  return new Request(`http://localhost${url}`, init)
}

function idCtx(id: string) {
  return { params: Promise.resolve({ id }) }
}

/** 轮询等待异步落库（审计为 fire-and-forget 写入）。 */
async function pollFor<T>(fn: () => Promise<T>, check: (v: T) => boolean, timeoutMs = 5000): Promise<T> {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (check(v)) return v
    if (Date.now() - t0 > timeoutMs) return v
    await new Promise((r) => setTimeout(r, 100))
  }
}

// ==============================
// beforeAll / afterAll
// ==============================
beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[knowledge-lifecycle] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `kb-e2e-${TEST_USER_ID}@hermesclaw.test`,
      name: "KB E2E User",
      role: "admin",
    },
  })

  for (const ws of [WS_A, WS_B]) {
    await prisma.workspace.upsert({
      where: { id: ws },
      update: {},
      create: { id: ws, name: `KB E2E ${ws}`, plan: "free", automationLevel: "L2", status: "active" },
    })
    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: ws, userId: TEST_USER_ID } },
      update: { role: "ADMIN" },
      create: { workspaceId: ws, userId: TEST_USER_ID, role: "ADMIN" },
    })
  }
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  // 清理本测试产生的知识域持久化行（store 持久化是 fire-and-forget，可能部分未落）
  for (const ws of [WS_A, WS_B]) {
    await prisma.knowledgeEvidence.deleteMany({ where: { queryId: { startsWith: "q-" } } }).catch(() => {})
    await prisma.knowledgeQuery.deleteMany({ where: { tenantId: ws } }).catch(() => {})
    await prisma.knowledgeDerivative.deleteMany({ where: { tenantId: ws } }).catch(() => {})
    await prisma.knowledgeAssetVersion.deleteMany({ where: { tenantId: ws } }).catch(() => {})
    await prisma.knowledgeAsset.deleteMany({ where: { tenantId: ws } }).catch(() => {})
    await prisma.knowledgeIndexSnapshot.deleteMany({ where: { tenantId: ws } }).catch(() => {})
    await prisma.auditLog.deleteMany({ where: { workspaceId: ws } }).catch(() => {})
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: ws } }).catch(() => {})
    await prisma.workspace.deleteMany({ where: { id: ws } }).catch(() => {})
  }
})

// ============================================================
// 测试 1：生命周期闭环（上传 → 未激活 fail-closed → 一键激活 → 可检索）
// ============================================================
describe("测试 1 — 知识资产生命周期闭环", () => {
  it("POST /api/knowledge/assets 登记资产（status=parsed）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await assetsPOST(
      makeRequest("/api/knowledge/assets", "POST", WS_A, {
        kind: "document",
        title: "退货政策手册",
        content: "退货政策：本公司支持 7 天无理由退货。无理由退货需保持商品完好。退货流程：提交申请、审核、退款。",
        businessDomain: "product",
        sensitivity: "internal",
      }),
    )
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.success).toBe(true)
    const data = body.data ?? body
    expect(data.assetId).toBeTruthy()
    expect(data.status).toBe("parsed")
    assetIdA = data.assetId
  })

  it("未激活时查询 fail-closed（service_degraded，不编造证据）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await queryPOST(
      makeRequest("/api/knowledge/query", "POST", WS_A, { query: "无理由退货政策" }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    const data = body.data ?? body
    // 已有入库内容但无 active 快照 → service_degraded（fail-closed，非 grounded）
    expect(data.answerStatus).not.toBe("grounded")
    expect(["service_degraded", "insufficient_evidence", "access_denied"]).toContain(data.answerStatus)
  })

  it("POST /api/knowledge/index-snapshots 一键激活（index→evaluate→approve→eval→promote）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await activatePOST(
      makeRequest("/api/knowledge/index-snapshots", "POST", WS_A, { assetId: assetIdA }),
    )
    expect(res.status).toBe(201)
    const body = await res.json()
    const data = body.data ?? body
    expect(data.evaluationStatus).toBe("pass")
    expect(data.citationCoverage).toBeGreaterThanOrEqual(0.8)
    indexSnapshotId = data.indexSnapshotId
  })

  it("激活后查询 grounded 且证据非空（闭环核心断言）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await queryPOST(
      makeRequest("/api/knowledge/query", "POST", WS_A, { query: "无理由退货政策" }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    const data = body.data ?? body
    expect(data.answerStatus).toBe("grounded")
    expect(data.evidence?.length).toBeGreaterThan(0)
    expect(data.evidence[0].assetVersionId).toBeTruthy()
    // 契约对齐 event-contracts KnowledgeAnswerWithEvidence：质量字段内联，receipt 为独立契约不随查询返回
    expect(data.knowledgeQueryId).toBeTruthy()
    expect(data.quality.retrievalConfidence).toBeGreaterThan(0)
    expect(["pass", "warning"]).toContain(data.quality.groundingStatus)
  })
})

// ============================================================
// 测试 2：CRUD 闭环（列表过滤/分页 + 单条读/改/软撤销）
// ============================================================
describe("测试 2 — 知识资产 CRUD 闭环", () => {
  it("登记第二份资产（image 类型，验证 kind 过滤）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await assetsPOST(
      makeRequest("/api/knowledge/assets", "POST", WS_A, {
        kind: "image",
        title: "产品主图-测试",
        content: "[IMAGE_PLACEHOLDER] 产品主图测试",
        businessDomain: "product",
        sensitivity: "internal",
      }),
    )
    expect(res.status).toBe(201)
    const body = await res.json()
    assetIdB = (body.data ?? body).assetId
    expect(assetIdB).toBeTruthy()
  })

  it("GET 列表：query 过滤命中 + kind 过滤 + 分页", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await assetsGET(
      makeRequest(`/api/knowledge/assets?query=${encodeURIComponent("退货")}&limit=10&offset=0`, "GET", WS_A),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    const data = body.data ?? body
    expect(data.total).toBeGreaterThanOrEqual(1)
    expect(data.assets.every((a: { title: string }) => a.title.includes("退货"))).toBe(true)

    // kind 过滤：image 只命中产品主图
    const res2 = await assetsGET(
      makeRequest("/api/knowledge/assets?kind=image", "GET", WS_A),
    )
    const data2 = (await res2.json()).data
    expect(data2.total).toBe(1)
    expect(data2.assets[0].title).toBe("产品主图-测试")

    // limit 截断：limit=1 时 items=1 但 total>=2
    const res3 = await assetsGET(makeRequest("/api/knowledge/assets?limit=1", "GET", WS_A))
    const data3 = (await res3.json()).data
    expect(data3.assets).toHaveLength(1)
    expect(data3.total).toBeGreaterThanOrEqual(2)
  })

  it("GET / PATCH / GET 单条：元数据更新生效", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const getRes = await assetGET(makeRequest(`/api/knowledge/assets/${assetIdB}`, "GET", WS_A), idCtx(assetIdB))
    expect(getRes.status).toBe(200)
    expect((await getRes.json()).data.asset.assetId).toBe(assetIdB)

    const patchRes = await assetPATCH(
      makeRequest(`/api/knowledge/assets/${assetIdB}`, "PATCH", WS_A, {
        title: "产品主图-已更名",
        sensitivity: "confidential",
        metadata: { usage: "详情页头图" },
      }),
      idCtx(assetIdB),
    )
    expect(patchRes.status).toBe(200)
    const patched = (await patchRes.json()).data.asset
    expect(patched.title).toBe("产品主图-已更名")
    expect(patched.sensitivity).toBe("confidential")
  })

  it("DELETE 软撤销 → status=revoked，单条仍可读（审计链保留）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const delRes = await assetDELETE(
      makeRequest(`/api/knowledge/assets/${assetIdB}`, "DELETE", WS_A),
      idCtx(assetIdB),
    )
    expect(delRes.status).toBe(200)
    const revoked = (await delRes.json()).data.asset
    expect(revoked.status).toBe("revoked")

    // 软删不物理删除：仍可 GET 到（带 revoked 状态）
    const getRes = await assetGET(makeRequest(`/api/knowledge/assets/${assetIdB}`, "GET", WS_A), idCtx(assetIdB))
    expect(getRes.status).toBe(200)
    expect((await getRes.json()).data.asset.status).toBe("revoked")
  })

  it("撤销后列表默认仍含 revoked（status 过滤可区分）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const resAll = await assetsGET(makeRequest("/api/knowledge/assets?status=revoked", "GET", WS_A))
    const dataAll = (await resAll.json()).data
    expect(dataAll.total).toBe(1)
    expect(dataAll.assets[0].assetId).toBe(assetIdB)
  })
})

// ============================================================
// 测试 3：对话慢道关联（chat ↔ knowledge 闭环）
// ============================================================
describe("测试 3 — 对话慢道消费知识证据闭环", () => {
  it("runSlowLanePipeline 命中已激活资产 → evidenceBlock 注入（与 chat-route-service 同入口）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const result = await runSlowLanePipeline({
      workspaceId: WS_A,
      userQuery: "无理由退货政策",
      taskId: `e2e-slow-${RUN}`,
      workflowRunId: `wf-e2e-${RUN}`,
      actorId: TEST_ACTOR,
      traceId: `trace-slow-${RUN}`,
    })

    expect(result.answerStatus).toBe("grounded")
    expect(result.evidenceBlock).toBeTruthy()
    expect(result.evidenceBlock).toContain("[知识库检索证据]")
    expect(result.evidenceCount).toBeGreaterThan(0)
    expect(result.receiptId).toBeTruthy()
  })

  it("慢道查询记录回流 GET /api/knowledge/queries（知识中心证据视图数据源）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await queriesGET(makeRequest("/api/knowledge/queries", "GET", WS_A))
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    // 慢道管线 + 直接 query 调用都应留下查询记录
    expect(data.queries.length).toBeGreaterThanOrEqual(2)
    const grounded = data.queries.find((q: { answerStatus: string }) => q.answerStatus === "grounded")
    expect(grounded).toBeTruthy()
    expect(grounded.auditTraceId).toBeTruthy()
  })

  it("空租户慢道查询 → evidenceBlock=null（chat 降级直答，不注入不编造）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const result = await runSlowLanePipeline({
      workspaceId: WS_B,
      userQuery: "无理由退货政策",
      taskId: `e2e-slow-b-${RUN}`,
      workflowRunId: `wf-e2e-b-${RUN}`,
      actorId: TEST_ACTOR,
      traceId: `trace-slow-b-${RUN}`,
    })

    expect(result.evidenceBlock).toBeNull()
    expect(result.answerStatus).not.toBe("grounded")
    // 空租户应为 access_denied（租户隔离）或 insufficient_evidence，绝不允许 grounded
    expect(["access_denied", "insufficient_evidence", "service_degraded"]).toContain(result.answerStatus)
  })
})

// ============================================================
// 测试 4：多租户隔离（跨 workspace 读/改/删全部拒绝）
// ============================================================
describe("测试 4 — 跨租户隔离", () => {
  it("GET / PATCH / DELETE 用 WS_B 操作 WS_A 资产 → 404", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const getRes = await assetGET(
      makeRequest(`/api/knowledge/assets/${assetIdA}`, "GET", WS_B),
      idCtx(assetIdA),
    )
    expect(getRes.status).toBe(404)

    const patchRes = await assetPATCH(
      makeRequest(`/api/knowledge/assets/${assetIdA}`, "PATCH", WS_B, { title: "hijack" }),
      idCtx(assetIdA),
    )
    expect(patchRes.status).toBe(404)

    const delRes = await assetDELETE(
      makeRequest(`/api/knowledge/assets/${assetIdA}`, "DELETE", WS_B),
      idCtx(assetIdA),
    )
    expect(delRes.status).toBe(404)

    // 原 workspace 资产未被破坏
    const res = await assetGET(makeRequest(`/api/knowledge/assets/${assetIdA}`, "GET", WS_A), idCtx(assetIdA))
    expect(res.status).toBe(200)
    expect((await res.json()).data.asset.title).toBe("退货政策手册")
  })

  it("WS_B 列表看不到 WS_A 资产；WS_B 查询不返回 WS_A 证据", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const listRes = await assetsGET(makeRequest("/api/knowledge/assets", "GET", WS_B))
    const data = (await listRes.json()).data
    expect(data.total).toBe(0)
    expect(data.assets).toHaveLength(0)

    const queryRes = await queryPOST(
      makeRequest("/api/knowledge/query", "POST", WS_B, { query: "无理由退货政策" }),
    )
    const qData = (await queryRes.json()).data
    expect(qData.answerStatus).not.toBe("grounded")
    expect(qData.evidence ?? []).toHaveLength(0)
  })
})

// ============================================================
// 测试 5：审计闭环（AuditLog traceId 可查）
// ============================================================
describe("测试 5 — 审计闭环", () => {
  it("审计写入在 API 响应返回前已落库（durability 回归：防 in-flight 写入竞态）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 回归背景：auditSinkFor 曾 void 丢弃 createAuditEntry 的 promise，store 的
    // await this.audit.write() 实为空等待 → 审计 insert 在途时测试清理删除
    // workspace → AuditLog_workspaceId_fkey 外键违反、治理留痕丢失。
    // 修复后契约：路由返回即审计已提交，无需任何轮询/等待即可查到。
    // （本用例在任何 pollFor 之前执行，若审计仍在途则必然查空而失败）

    // 1. 激活链路审计（knowledge.asset.evaluate，发生在测试 1 的 POST 返回前）
    const evalRows = await prisma.auditLog.findMany({
      where: { workspaceId: WS_A, action: "knowledge.asset.evaluate" },
      select: { id: true },
    })
    expect(evalRows.length).toBeGreaterThanOrEqual(1)

    // 2. fail-closed 查询审计（WS_B 空租户 access_denied，发生在测试 3/4 的调用返回前）
    const failRows = await prisma.auditLog.findMany({
      where: {
        workspaceId: WS_B,
        action: { in: ["knowledge.query", "knowledge.access.denied"] },
      },
      select: { id: true },
    })
    expect(failRows.length).toBeGreaterThanOrEqual(1)
  })

  it("knowledge.asset.update / revoke 事件落 AuditLog（traceId 可查）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const rows = await pollFor(
      () =>
        prisma.auditLog.findMany({
          where: {
            workspaceId: WS_A,
            action: { in: ["knowledge.asset.update", "knowledge.asset.revoke"] },
          },
          select: { action: true, traceId: true, riskLevel: true },
        }),
      (rs) => rs.some((r) => r.action === "knowledge.asset.revoke"),
    )

    const update = rows.find((r) => r.action === "knowledge.asset.update")
    const revoke = rows.find((r) => r.action === "knowledge.asset.revoke")
    expect(update).toBeTruthy()
    expect(update.traceId).toBeTruthy()
    expect(revoke).toBeTruthy()
    expect(revoke.riskLevel).toBe("high")
  })
})
