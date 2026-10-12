/**
 * M11.2 #3：github-connector.fetchGitHubRepoContents 应改走 storeReceipt
 *
 * 验证：
 * - 调用 storeReceipt 而非直接 prisma.actionReceipt.create
 * - 落库字段完整（receiptId / taskId / workflowRunId / connectorId / idempotencyKey / outcome / executedAt / response / workspaceId / traceId / version / compensationStrategy）
 * - 透传 lease.traceId
 * - 不传 lease 时使用合理默认值（向后兼容）
 *
 * 实现策略：vi.mock 替换 storeReceipt 捕获入参（不依赖真实 GitHub API 调用结果）。
 */
import { describe, it, expect, beforeEach, vi } from "vitest"
import type { ConnectorLease } from "@orrix/agent-os/event-contracts"

// === Mock storeReceipt ===
const storeReceiptCalls: Array<Record<string, unknown>> = []
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn(async (input: Record<string, unknown>) => {
    storeReceiptCalls.push(input)
  }),
  getReceiptsByTask: vi.fn(),
  getReceiptsByWorkflowRun: vi.fn(),
  getReceiptsByConnector: vi.fn(),
  getReceiptById: vi.fn(),
  findMissingReceipts: vi.fn(),
}))

const TEST_WS = "m11-2-github-connector-test"

beforeEach(() => {
  storeReceiptCalls.length = 0
  vi.clearAllMocks()
})

// ============================================================
// 单元测试：mock fetch + 真实 storeReceipt mock
// ============================================================

describe("github-connector.fetchGitHubRepoContents 改走 storeReceipt（M11.2 #3）", () => {
  beforeEach(() => {
    storeReceiptCalls.length = 0
    vi.clearAllMocks()
  })

  it("调用 storeReceipt 而非 prisma.actionReceipt.create（mock 模式下不依赖 DB）", async () => {
    // Mock GitHub API 返回
    global.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ name: "repo", path: "README.md", content: "mocked" }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }) as typeof fetch

    // 动态 import 在 mock 之后
    const { fetchGitHubRepoContents } = await import(
      "@/lib/server/connectors/github-connector"
    )

    await fetchGitHubRepoContents({
      connectorId: "conn-github-test",
      workspaceId: TEST_WS,
      repoOwner: "vercel",
      repoName: "next.js",
      branch: "main",
    })

    // 验证调用了 storeReceipt 一次
    expect(storeReceiptCalls.length).toBe(1)

    const receipt = storeReceiptCalls[0]
    // 验证字段完整
    expect(receipt.receiptId).toMatch(/^rcpt-github-/)
    expect(receipt.taskId).toBeTruthy()
    expect(receipt.workflowRunId).toBeTruthy()
    expect(receipt.connectorId).toBeTruthy()
    expect(receipt.idempotencyKey).toBeTruthy()
    expect(receipt.outcome).toBe("success")
    expect(receipt.executedAt).toBeTruthy()
    expect(receipt.response).toBeDefined()
    expect(receipt.workspaceId).toBe(TEST_WS)
    expect(receipt.version).toBe("1.0.0") // ACTION_RECEIPT_VERSION
    expect(receipt.compensationStrategy).toContain("read-only")
  })

  it("传入 lease 时透传 lease.taskId / lease.connectorId / lease.traceId", async () => {
    global.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ content: "ok" }), { status: 200 })
    }) as typeof fetch

    const { fetchGitHubRepoContents } = await import(
      "@/lib/server/connectors/github-connector"
    )

    const lease: ConnectorLease = {
      leaseId: "lease-test-001",
      taskId: "task-from-lease",
      workspaceId: TEST_WS,
      connectorId: "connector-from-lease",
      runtimeId: "runtime-001",
      grantedAt: "2026-07-06T10:00:00Z",
      expiresAt: "2026-07-07T10:00:00Z",
      scope: ["read"],
      maxRiskLevel: "low",
      status: "active",
      version: "1.0.0",
      traceId: "trace-from-lease-001",
    }

    await fetchGitHubRepoContents({
      connectorId: "conn-github-test",
      workspaceId: TEST_WS,
      repoOwner: "vercel",
      repoName: "next.js",
      lease,
    })

    expect(storeReceiptCalls.length).toBe(1)
    const receipt = storeReceiptCalls[0]
    expect(receipt.taskId).toBe("task-from-lease")
    expect(receipt.connectorId).toBe("connector-from-lease")
    expect(receipt.traceId).toBe("trace-from-lease-001")
  })

  it("不传 lease / idempotencyKey / workflowRunId 时使用占位默认值（向后兼容）", async () => {
    global.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ content: "ok" }), { status: 200 })
    }) as typeof fetch

    const { fetchGitHubRepoContents } = await import(
      "@/lib/server/connectors/github-connector"
    )

    await fetchGitHubRepoContents({
      connectorId: "conn-github-test",
      workspaceId: TEST_WS,
      repoOwner: "vercel",
      repoName: "next.js",
    })

    expect(storeReceiptCalls.length).toBe(1)
    const receipt = storeReceiptCalls[0]
    // 占位默认值
    expect(receipt.taskId).toMatch(/^task-github-/)
    expect(receipt.workflowRunId).toMatch(/^run-github-/)
    expect(receipt.idempotencyKey).toMatch(/^idem-github-/)
    // 不传 lease → traceId 为 undefined
    expect(receipt.traceId).toBeUndefined()
  })

  it("传入自定义 idempotencyKey 和 workflowRunId 时透传（chat 路由兼容路径）", async () => {
    global.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ content: "ok" }), { status: 200 })
    }) as typeof fetch

    const { fetchGitHubRepoContents } = await import(
      "@/lib/server/connectors/github-connector"
    )

    await fetchGitHubRepoContents({
      connectorId: "conn-github-test",
      workspaceId: TEST_WS,
      repoOwner: "vercel",
      repoName: "next.js",
      idempotencyKey: "idem-custom-001",
      workflowRunId: "run-custom-001",
    })

    expect(storeReceiptCalls.length).toBe(1)
    const receipt = storeReceiptCalls[0]
    expect(receipt.idempotencyKey).toBe("idem-custom-001")
    expect(receipt.workflowRunId).toBe("run-custom-001")
  })
})

// 注：集成测试（真实 storeReceipt → DB 落库验证）当前受 Prisma 7 + adapter metadata 缓存 bug
// 影响，无法在 vitest 中跑通（参见 CLAUDE.md §13.4）。单元测试已覆盖所有字段透传契约。
// DB 可用场景下，由已有的 phase6-audit-rollback.test.ts 间接覆盖 storeReceipt 落库逻辑。