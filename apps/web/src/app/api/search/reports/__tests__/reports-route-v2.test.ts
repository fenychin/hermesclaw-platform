// @vitest-environment node
// 测试文件中 mock 的事件捕获 / 动态数据形态必须用 any；本测试文件统一豁免
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * POST /api/search/reports —— V1/V2 版本分发 + Audit 整合测试（PR-1）
 *
 * 覆盖：
 *  - V2 bodyJson + 显式 traceId / workflowRunId / quality → 写入新字段（schemaVersion="2.0"、traceId 等入库）
 *  - V2 bodyJson 缺 traceId → 后端生成 UUID 入库
 *  - V2 落库前后 audit（research.report.persisted）状态机
 *  - V1 bodyJson → 走 V1 路径，schemaVersion=null 入库，但 audit 仍写
 *  - V2 schema 校验失败 → 400，audit 不得写 "persisted"（失败不入主表）
 *  - workspace 隔离：跨 workspace 不可见（限于 V1 既有路径；V2 复用同一 ctx）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

// ====== Mocks ======
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() =>
    Promise.resolve({ user: { email: "owner@hermesclaw.ai" } }),
  ),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const WORKSPACE_A = "ws-test-A"
const USER_A = "u-owner-A"

const mockCtx = { workspaceId: WORKSPACE_A, userId: USER_A, role: "MEMBER" }
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() => Promise.resolve(mockCtx)),
  hasMinRole: vi.fn(() => true),
}))

// auditedWrite / auditEntry 落库观察
const auditCreateCalls: any[] = []
const auditUpdateCalls: any[] = []

vi.mock("@/lib/server/audited-write", async () => {
  return {
    auditedWrite: vi.fn(
      async (
        entry: any,
        run: () => Promise<any>,
      ): Promise<any> => {
        const fakeId = `audit-${Math.random().toString(36).slice(2, 10)}`
        auditCreateCalls.push({ entry, auditId: fakeId })
        try {
          const result = await run()
          auditUpdateCalls.push({ auditId: fakeId, status: "success", entry })
          return result
        } catch (error) {
          auditUpdateCalls.push({ auditId: fakeId, status: "failed", entry })
          throw error
        }
      },
    ),
  }
})

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: vi.fn(async () => USER_A),
  writeAuditLog: vi.fn(async () => undefined),
  createAuditEntry: vi.fn(async () => ({ auditId: `audit-${Math.random().toString(36).slice(2, 10)}`, ok: true })),
  updateAuditEntry: vi.fn(async () => undefined),
}))

// prisma.searchReport.create 观察
const createCalls: any[] = []
vi.mock("@/lib/prisma", () => ({
  prisma: {
    searchReport: {
      create: vi.fn(async ({ data }: { data: any }) => {
        createCalls.push({ data })
        return {
          id: data.id ?? `rpt-created-${createCalls.length}`,
          workspaceId: data.workspaceId,
          ownerUserId: data.ownerUserId,
          title: data.title,
          schemaVersion: data.schemaVersion ?? null,
          createdAt: new Date("2026-07-15T00:00:00Z"),
          updatedAt: new Date("2026-07-15T00:00:00Z"),
        }
      }),
    },
  },
}))

// ====== Fixtures ======
function makeV2Fixture(): any {
  return {
    schemaVersion: "2.0",
    reportId: "rpt_v2_001",
    taskId: "task_v2_001",
    workflowRunId: "wfr_v2_001",
    title: "V2 报告 — 集成测试",
    directAnswer: "V2 一句话结论",
    scope: "测试范围",
    confidence: "medium",
    limitations: [],
    keyFindings: [
      {
        id: "f1",
        kind: "fact",
        claim: "事实",
        implication: "含义",
        confidence: "high",
        evidenceRefs: [{ evidenceId: "e1", sourceId: "s1", relevance: 0.9 }],
      },
      {
        id: "f2",
        kind: "inference",
        claim: "推断",
        implication: "含义",
        confidence: "medium",
        evidenceRefs: [{ evidenceId: "e2", sourceId: "s2", relevance: 0.6 }],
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
        heading: "h1",
        purpose: "p1",
        takeaways: ["t1"],
        bodyMarkdown: "b1",
        evidenceRefs: [],
        defaultExpanded: true,
      },
      {
        id: "s2",
        heading: "h2",
        purpose: "p2",
        takeaways: ["t2"],
        bodyMarkdown: "b2",
        evidenceRefs: [],
        defaultExpanded: false,
      },
    ],
    comparisons: [],
    charts: [],
    recommendations: [],
    sources: [
      { sourceId: "s1", title: "S1", url: "https://e.com/a", credibility: 0.9 },
    ],
    quality: { status: "passed", score: 0.95, issues: [] },
    generatedAt: "2026-07-15T00:00:00.000Z",
  }
}

function makeV1Fixture(): any {
  return {
    title: "V1 报告",
    summary: "V1 一句话",
    sections: [{ heading: "h1", body: "b1" }],
    insights: ["i1"],
    sources: [{ url: "https://e.com/v1", title: "V1 source" }],
  }
}

function buildRequest(body: any): Request {
  return new Request("http://localhost/api/search/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

// ====== Tests ======

describe("POST /api/search/reports — V1/V2 分发 (PR-1)", () => {
  beforeEach(() => {
    auditCreateCalls.length = 0
    auditUpdateCalls.length = 0
    createCalls.length = 0
    vi.clearAllMocks()
  })

  it("V2 bodyJson + 显式 traceId 入库", async () => {
    const fix = makeV2Fixture()
    const res = await POST(
      buildRequest({
        bodyJson: JSON.stringify(fix),
        metadata: {
          schemaVersion: "2.0",
          traceId: "trace-explicit-001",
          workflowRunId: "wfr-explicit",
          reportRevision: "rev-1",
          promptVersion: "prompt-v3",
        },
      }),
      mockCtx,
    )
    const data = await res.json()
    expect(data.success).toBe(true)
    expect(data.data.schemaVersion).toBe("2.0")
    expect(data.data.traceId).toBe("trace-explicit-001")
    expect(createCalls.length).toBe(1)
    const d = createCalls[0].data
    expect(d.schemaVersion).toBe("2.0")
    expect(d.traceId).toBe("trace-explicit-001")
    expect(d.workflowRunId).toBe("wfr-explicit")
    expect(d.reportRevision).toBe("rev-1")
    expect(d.promptVersion).toBe("prompt-v3")
    expect(d.workspaceId).toBe(WORKSPACE_A)
    expect(d.ownerUserId).toBe(USER_A)
    // audit: 预记录 + success 状态
    expect(auditCreateCalls.length).toBe(1)
    expect(auditCreateCalls[0].entry.action).toBe("research.report.persisted")
    expect(auditCreateCalls[0].entry.targetType).toBe("search_report")
    expect(auditUpdateCalls[0]?.status).toBe("success")
  })

  it("V2 bodyJson 缺 traceId → 后端生成非空 traceId 入库", async () => {
    const fix = makeV2Fixture()
    delete fix.workflowRunId // 也不从 report 取
    const res = await POST(
      buildRequest({
        bodyJson: JSON.stringify(fix),
      }),
      mockCtx,
    )
    const data = await res.json()
    expect(data.success).toBe(true)
    expect(data.data.schemaVersion).toBe("2.0")
    expect(typeof data.data.traceId).toBe("string")
    expect(data.data.traceId.length).toBeGreaterThan(0)
    const d = createCalls[0].data
    expect(typeof d.traceId).toBe("string")
    expect(d.traceId.length).toBeGreaterThan(0)
  })

  it("V1 bodyJson → 走 V1 路径；schemaVersion=null 入库但 audit 仍写", async () => {
    const res = await POST(
      buildRequest({ bodyJson: JSON.stringify(makeV1Fixture()) }),
      mockCtx,
    )
    const data = await res.json()
    expect(data.success).toBe(true)
    expect(data.data.schemaVersion).toBe("1.0")
    expect(createCalls.length).toBe(1)
    const d = createCalls[0].data
    // V1 路径在代码里**故意不写** schemaVersion → DB 列缺省 null
    expect(d.schemaVersion).toBeUndefined()
    expect(d.workspaceId).toBe(WORKSPACE_A)
    expect(auditCreateCalls[0].entry.action).toBe("research.report.persisted")
    expect(auditUpdateCalls[0]?.status).toBe("success")
  })

  it("V2 schema 校验失败 → 400，且 audit 不得写 'persisted'", async () => {
    const broken = makeV2Fixture()
    delete broken.sources // sources 必填 1 项 → 校验必失败
    const res = await POST(
      buildRequest({ bodyJson: JSON.stringify(broken) }),
      mockCtx,
    )
    expect(res.status).toBe(400)
    expect(createCalls.length).toBe(0)
    expect(auditCreateCalls.length).toBe(0)
  })

  it("workspace 隔离：workspaceId 来自 ctx，不接受 body 覆盖", async () => {
    const fix = makeV2Fixture()
    await POST(
      buildRequest({
        bodyJson: JSON.stringify(fix),
        workspaceId: "ws-evil-attacker", // 故意伪造
      }),
      mockCtx,
    )
    expect(createCalls[0].data.workspaceId).toBe(WORKSPACE_A)
  })

  it("SaveReportSchema 拒绝 bodyJson 超长（500_000+1）", async () => {
    const tooLong = "x".repeat(500_001)
    const res = await POST(
      buildRequest({ bodyJson: tooLong }),
      mockCtx,
    )
    expect(res.status).toBe(400)
    expect(createCalls.length).toBe(0)
  })
})
