/**
 * /api/connectors/[id]/execute 路由层 zod 校验测试（M11.2 #1）
 * ========================================================================
 *
 * 覆盖：
 * 1. 合法 HTTP input payload → 通过校验，进入下游（mock fetch）
 * 2. 缺少 url 字段 → 400 INVALID_CONNECTOR_INPUT
 * 3. url 非法（非 URL） → 400 INVALID_CONNECTOR_INPUT
 * 4. method 枚举非法 → 400 INVALID_CONNECTOR_INPUT
 * 5. 业务语言翻译（CLAUDE.md §14.2 / §14.4）：错误信息不含 ZodError 原文
 *
 * 注意：
 * - 该测试聚焦路由层 zod 校验，不验证 fetch 真实网络行为
 * - 下游 executeHttpConnector 内部会调用 Prisma/Audit，为减少耦合，
 *   通过 vi.mock 把它们替换为 noop，并只验证路由层响应（200/400）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// === Mock Prisma（仅返回 connector 存在性所需的最小数据集）===
const mockConnectorFindUnique = vi.fn()
const mockApprovalFindUnique = vi.fn()
const mockActionReceiptCreate = vi.fn()
const mockWriteAuditLog = vi.fn()
const mockCreateAuditEntry = vi.fn().mockResolvedValue({ auditId: "mock-audit-id" })
const mockUpdateAuditEntry = vi.fn().mockResolvedValue({})
const mockActorFromSession = vi.fn().mockResolvedValue("system")

// === Mock guardrail（P0-5 修复：checkAutomationGate 需要 mock）===
const mockCheckAutomationGate = vi.fn().mockResolvedValue({ ok: true, response: null })

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connector: {
      findUnique: (...args: unknown[]) => mockConnectorFindUnique(...args),
    },
    approvalCheckpoint: {
      findUnique: (...args: unknown[]) => mockApprovalFindUnique(...args),
    },
    actionReceipt: {
      create: (...args: unknown[]) => mockActionReceiptCreate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  createAuditEntry: (...args: unknown[]) => mockCreateAuditEntry(...args),
  updateAuditEntry: (...args: unknown[]) => mockUpdateAuditEntry(...args),
  actorFromSession: () => mockActorFromSession(),
}))

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: (...args: unknown[]) => mockCheckAutomationGate(...args),
}))

// === Mock receipt-store ===
vi.mock("@/lib/server/connectors/receipt-store", () => ({
  storeReceipt: vi.fn().mockResolvedValue(undefined),
}))

// === Mock channel-config（http-connector 内部调用的租约/渠道校验，避免依赖 openclaw CLI）===
vi.mock("@/lib/server/adapters/openclaw/channel-config", () => ({
  validateChannelConfig: vi.fn().mockResolvedValue(true),
  validateLeaseToken: vi.fn().mockResolvedValue(undefined),
  LeaseTokenValidationError: class LeaseTokenValidationError extends Error {},
}))

// === Mock SSRF DNS 校验（2026-09-03 http-connector 新增 DNS 解析层校验；
//     测试环境无法解析 api.example.com，此处仅放行静态校验路径，SSRF 单元测试在 openclaw-adapter 包内）===
vi.mock("@orrix/agent-os/adapter/browser", () => ({
  assertDnsResolvedSafe: vi.fn().mockResolvedValue({ ok: true }),
}))

// === Mock withRBAC：直接执行 handler，注入 workspace 上下文 ===
vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: (req: Request, ctx: unknown) => Promise<Response>) => {
    return async (req: Request) => handler(req, { workspaceId: "ws-test", role: "ADMIN" })
  },
}))

// === Mock next/server 返回的 Response.json 形状（用于断言） ===
// 我们用全局 Response（Node 18+ 原生 fetch Response）作为底层断言对象。
// 无需额外 mock。

// === Mock fetch（避免真实网络） ===
const mockFetch = vi.fn()
;(globalThis as unknown as { fetch: typeof fetch }).fetch = mockFetch

// === 被测对象 ===
const { POST } = await import("@/app/api/connectors/[id]/execute/route")

describe("/api/connectors/[id]/execute — 路由层 zod 校验", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 路由层在 zod 校验通过后会查找 connector，mock 返回存在
    mockConnectorFindUnique.mockResolvedValue({
      id: "conn_http_001",
      workspaceId: "ws-test",
      name: "Mock HTTP Connector",
      category: "api",
      config: { host: "https://api.example.com" },
    })
    // 默认 fetch 返回 200
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => '{"ok":true}',
    })
  })

  const buildReq = (body: unknown) =>
    new Request("http://localhost:3000/api/connectors/conn_http_001/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })

  it("合法 HTTP input payload → 200 OK + receipt", async () => {
    const req = buildReq({
      input: { url: "https://api.example.com/v1/hook" },
      taskId: "task-001",
      workflowRunId: "wf-run-001",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { success: boolean; data: { receipt: unknown } }
    expect(body.success).toBe(true)
    expect(body.data.receipt).toBeDefined()
  })

  it("缺 url 字段 → 400 INVALID_CONNECTOR_INPUT", async () => {
    const req = buildReq({
      input: { body: { foo: "bar" } }, // ← 缺 url
      taskId: "task-001",
      workflowRunId: "wf-run-001",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } }
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("INVALID_CONNECTOR_INPUT")
    // 业务语言翻译：error message 必须中文且包含"url"提示
    expect(body.error.message).toContain("url")
    // 不能直接暴露 ZodError 原文（CLAUDE.md §14.2）
    expect(body.error.message).not.toContain("ZodError")
    expect(body.error.message).not.toContain("Required")
  })

  it("url 非法（非 URL） → 400 INVALID_CONNECTOR_INPUT", async () => {
    const req = buildReq({
      input: { url: "not-a-url" },
      workflowRunId: "wf-run-001",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } }
    expect(body.error.code).toBe("INVALID_CONNECTOR_INPUT")
  })

  it("method 枚举非法 → 400 INVALID_CONNECTOR_INPUT", async () => {
    const req = buildReq({
      input: { url: "https://api.example.com", method: "INVALID" },
      workflowRunId: "wf-run-001",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } }
    expect(body.error.code).toBe("INVALID_CONNECTOR_INPUT")
  })

  it("input 为空对象 → 400 INVALID_CONNECTOR_INPUT（缺 url）", async () => {
    const req = buildReq({ input: {}, workflowRunId: "wf-run-001" })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } }
    expect(body.error.code).toBe("INVALID_CONNECTOR_INPUT")
  })

  it("category 不在 discriminatedUnion 中 → 400", async () => {
    // 模拟调用方错误地传入了 category=im（不是 http）
    const req = buildReq({
      input: {
        category: "im",
        channel: "wechat",
        to: "openid",
        body: "hi",
      },
      workflowRunId: "wf-run-001",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    // HttpConnectorInputSchema 要求 category=http，否则 schema 校验失败
    // → 路由层抛 400
    expect(res.status).toBe(400)
  })

  it("request body 为非法 JSON → 400 INVALID_CONNECTOR_INPUT（zod 先于 workflowRunId 校验）", async () => {
    // req.json() 失败时 body 兜底为 {}，nestedInput 为 {}，缺少 url → zod 校验先抛 400
    const req = new Request("http://localhost:3000/api/connectors/conn_http_001/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json",
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string } }
    expect(body.error.code).toBe("INVALID_CONNECTOR_INPUT")
  })

  it("workflowRunId 缺失（input 合法）→ 400 WORKFLOW_RUN_ID_REQUIRED（P0-5 修复）", async () => {
    // input 合法（含 url），但 workflowRunId 缺失 → 路由层 zod 校验通过后命中必填校验
    const req = buildReq({
      input: { url: "https://api.example.com/v1/hook" },
      taskId: "task-001",
      // workflowRunId 故意缺失
    })

    const res = await POST(req, { params: Promise.resolve({ id: "conn_http_001" }) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: { code: string } }
    expect(body.error.code).toBe("WORKFLOW_RUN_ID_REQUIRED")
  })
})