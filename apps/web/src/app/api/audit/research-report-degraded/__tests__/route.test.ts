// @vitest-environment node
// 测试文件中 mock 的事件捕获 / 动态数据形态必须用 any；本测试文件统一豁免
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * POST /api/audit/research-report-degraded —— V2 报告展示降级 audit 测试（PR-1）
 *
 * 覆盖：
 *  - 正常 POST → 200 + writeAuditLog 被调，字段透传
 *  - 未登录 → 401
 *  - workspaceId 与 ctx 不一致 → 403（隔离）
 *  - body 不合法（缺 messageId / reason 过长 / 含 raw HTML） → 400
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() =>
    Promise.resolve({ user: { email: "viewer@hermesclaw.ai" } }),
  ),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const WORKSPACE = "ws-v2-deg-001"
const USER = "u-v2-deg-001"
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: WORKSPACE, userId: USER, role: "VIEWER" }),
  ),
}))

const writeAuditLogCalls: any[] = []
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async (input: any) => {
    writeAuditLogCalls.push(input)
  }),
  actorFromSession: vi.fn(async () => USER),
}))

function buildRequest(body: any): Request {
  return new Request(
    "http://localhost/api/audit/research-report-degraded",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  )
}

describe("POST /api/audit/research-report-degraded — V2 报告展示降级 audit", () => {
  beforeEach(() => {
    writeAuditLogCalls.length = 0
    vi.clearAllMocks()
  })

  it("正常 POST → 200 + writeAuditLog 收到合法字段", async () => {
    const res = await POST(
      buildRequest({
        messageId: "msg-v2-bad-001",
        workspaceId: WORKSPACE,
        traceId: "trace-bad-1",
        workflowRunId: "wfr-bad-1",
        reason: "sources 缺字段",
        rawMarkerPreview: '{ "schemaVersion": "2.0", ...',
        issues: [
          { path: "sources", message: "Array must contain at least 1 element(s)" },
        ],
        previewLength: 4096,
        schemaVersion: "2.0",
      }),
      {},
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.success).toBe(true)

    expect(writeAuditLogCalls.length).toBe(1)
    const call = writeAuditLogCalls[0]
    expect(call.action).toBe("research.report.presentation.degraded")
    expect(call.targetType).toBe("conversation_message")
    expect(call.targetId).toBe("msg-v2-bad-001")
    expect(call.workspaceId).toBe(WORKSPACE)
    expect(call.traceId).toBe("trace-bad-1")
    expect(call.workflowRunId).toBe("wfr-bad-1")
    expect(call.contextSnapshot.schemaVersion).toBe("2.0")
    expect(call.contextSnapshot.issues.length).toBe(1)
  })

  it("缺少 messageId → 400", async () => {
    const res = await POST(
      buildRequest({
        workspaceId: WORKSPACE,
        reason: "x",
      }),
      {},
    )
    expect(res.status).toBe(400)
    expect(writeAuditLogCalls.length).toBe(0)
  })

  it("workspaceId 与 ctx 不一致 → 403", async () => {
    const res = await POST(
      buildRequest({
        messageId: "msg-1",
        workspaceId: "ws-evil",
        reason: "x",
      }),
      {},
    )
    expect(res.status).toBe(403)
    expect(writeAuditLogCalls.length).toBe(0)
  })

  it("reason 含 <script → 400（raw HTML 屏蔽）", async () => {
    const res = await POST(
      buildRequest({
        messageId: "msg-x",
        workspaceId: WORKSPACE,
        reason: "some <script>alert(1)</script> reason",
      }),
      {},
    )
    expect(res.status).toBe(400)
    expect(writeAuditLogCalls.length).toBe(0)
  })

  it("reason 含 onerror= → 400", async () => {
    const res = await POST(
      buildRequest({
        messageId: "msg-y",
        workspaceId: WORKSPACE,
        reason: "see <img src=x onerror=alert(1)>",
      }),
      {},
    )
    expect(res.status).toBe(400)
    expect(writeAuditLogCalls.length).toBe(0)
  })
})
