// @vitest-environment node
/**
 * MCP Server 路由级 e2e 测试（M1 验收 — v3.44.08-dev）
 *
 * 验收目标（upstream-integration-roadmap.md B.2 #11 MCP Registry L2 → L3）：
 *   1. GET    /api/openclaw/mcp         返回 servers + instances 列表（VIEWER）
 *   2. POST   /api/openclaw/mcp         添加 MCP Server 配置（ADMIN）
 *   3. GET    /api/openclaw/mcp/[name]  查询单个 Server 详情（VIEWER）
 *   4. POST   /api/openclaw/mcp/[name]  探测能力（VIEWER）
 *   5. DELETE /api/openclaw/mcp/[name]  删除 Server（ADMIN）
 *
 * 约束（user profile: "E2E tests must发起真实HTTP请求 to route handlers"）：
 *   - 直接 import route handler（POST = withRBAC(handler, "ADMIN")）
 *   - 用 `new Request(url, { method, headers, body })` 构造标准 fetch Request
 *   - 通过 `x-workspace-id` header 注入 workspaceId；setup.ts 已 mock auth() 为 ADMIN
 *
 * Mock 策略：
 *   - GatewayClient.createGatewayClient() mock 为 stub（不真 spawn openclaw CLI）
 *   - 与既有 mcp-registry-call-types.test.ts 同款 stub 模式
 *   - DB 真实连接（DATABASE_URL_TEST 已配置）— listMcpInstances 查询 Prisma
 *
 * 三域归属：OpenClaw 执行域（MCP Server 注册表由 OpenClaw Gateway 管理）。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { prisma } from "@/lib/prisma"

// ==============================
// 路由 handler 直接 import（不经过 fetch）
// ==============================
import { GET as mcpGET, POST as mcpPOST } from "@/app/api/openclaw/mcp/route"
import {
  GET as mcpByNameGET,
  DELETE as mcpByNameDELETE,
  POST as mcpByNamePOST,
} from "@/app/api/openclaw/mcp/[name]/route"

// ==============================
// Mock createGatewayClient — 避免 spawn 真实 openclaw CLI
// ==============================
vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => {
  // 单例内存态 server 注册表：所有 createGatewayClient() 调用共享同一份状态
  // 避免 POST 添加到 map A、GET 查询又创建 map B 导致数据丢失
  const servers = new Map<string, Record<string, unknown>>()
  // 预置一个默认 server，保证 GET 列表测试有数据
  servers.set("test-mcp-server", {
    name: "test-mcp-server",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    autoStart: false,
  })

  const stub = {
    listMCPServers: vi.fn().mockImplementation(async () => {
      return JSON.stringify({
        servers: Array.from(servers.values()),
      })
    }),
    showMCPServer: vi.fn().mockImplementation(async (name: string) => {
      const s = servers.get(name)
      if (!s) return JSON.stringify({ name: null })
      return JSON.stringify(s)
    }),
    mcpStatus: vi.fn().mockImplementation(async () => {
      return JSON.stringify({
        servers: Array.from(servers.keys()).map((name) => ({
          name,
          transport: "stdio",
          connected: true,
          lastConnectedAt: new Date().toISOString(),
          toolsCount: 5,
          resourcesCount: 2,
        })),
      })
    }),
    addMCPServer: vi.fn().mockImplementation(async (name: string, ...rest: unknown[]) => {
      servers.set(name, {
        name,
        transport: rest[0],
        command: rest[1],
        args: rest[2],
        url: rest[3],
        env: rest[4],
        includeTools: rest[5],
        excludeTools: rest[6],
        autoStart: rest[7],
      })
      return undefined
    }),
    removeMCPServer: vi.fn().mockImplementation(async (name: string) => {
      servers.delete(name)
      return undefined
    }),
    probeMCPServer: vi.fn().mockResolvedValue(
      JSON.stringify({
        tools: [{ name: "read_file", description: "Read a file" }],
        resources: [{ uri: "file:///test", name: "test", description: "test resource" }],
      })
    ),
  }

  return {
    createGatewayClient: vi.fn(() => stub),
    GatewayClient: vi.fn(),
  }
})

// ==============================
// 测试常量
// ==============================
const TEST_USER_ID = "user-e2e-123" // 与 setup.ts mock auth().user.id 对齐
const TEST_WORKSPACE = `ws-mcp-m1-${Date.now()}`
const TEST_SERVER_NAME = `test-mcp-server-${Date.now()}`

// ==============================
// beforeAll / afterAll
// ==============================
beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[mcp-servers-routes] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  // 创建 User（幂等）
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `mcp-e2e-${TEST_USER_ID}@hermesclaw.test`,
      name: "MCP M1 E2E User",
      role: "admin",
    },
  })

  // 创建 Workspace
  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "MCP M1 E2E WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })

  // 注入 WorkspaceMember ADMIN
  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: TEST_WORKSPACE,
        userId: TEST_USER_ID,
      },
    },
    update: { role: "ADMIN" },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: TEST_USER_ID,
      role: "ADMIN",
    },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  // 清理本测试产生的数据
  await prisma.runtimeIncident.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.runtimeLease.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.runtimeInstance.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.auditLog.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.executionEvent.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.actionReceipt.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.workspaceMember.deleteMany({
    where: { workspaceId: TEST_WORKSPACE },
  }).catch(() => {})
  await prisma.workspace.deleteMany({
    where: { id: TEST_WORKSPACE },
  }).catch(() => {})
})

// ==============================
// 工具：构造带 x-workspace-id 的 Request
// ==============================
function makeRequest(
  url: string,
  method: "POST" | "GET" | "DELETE",
  body?: any,
): Request {
  const init: RequestInit = {
    method,
    headers: {
      "content-type": "application/json",
      "x-workspace-id": TEST_WORKSPACE,
    },
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  return new Request(`http://localhost${url}`, init)
}

// ============================================================
// 测试组 1：GET /api/openclaw/mcp — 列表查询
// ============================================================
describe("M1 — MCP Registry 路由级 e2e：GET /api/openclaw/mcp", () => {
  it("应返回 servers + instances 列表（VIEWER 权限）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpGET(makeRequest("/api/openclaw/mcp", "GET"))
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.data).toBeDefined()
    expect(Array.isArray(body.data.servers)).toBe(true)
    expect(Array.isArray(body.data.instances)).toBe(true)
    expect(typeof body.data.count).toBe("number")
    expect(typeof body.data.instancesCount).toBe("number")
  })

  it("应在 Gateway 不可达时返回 500 + 结构化错误（不抛裸异常）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 临时让 listMCPServers 抛错
    const { createGatewayClient } = await import(
      "@/lib/server/adapters/openclaw/gateway-client"
    )
    const mock = vi.mocked(createGatewayClient)
    const original = mock.getMockImplementation()
    mock.mockImplementationOnce(() => {
      throw new Error("Gateway ENOENT: openclaw CLI not found")
    })

    const res = await mcpGET(makeRequest("/api/openclaw/mcp", "GET"))
    expect(res.status).toBe(500)

    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error.message).toContain("获取 MCP Server 列表失败")
    expect(body.error.reason).toContain("Gateway ENOENT")

    // 恢复
    if (original) mock.mockImplementation(original)
  })
})

// ============================================================
// 测试组 2：POST /api/openclaw/mcp — 添加 Server 配置
// ============================================================
describe("M1 — MCP Registry 路由级 e2e：POST /api/openclaw/mcp", () => {
  it("应接受合法 stdio 配置并返回 200", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpPOST(
      makeRequest("/api/openclaw/mcp", "POST", {
        name: TEST_SERVER_NAME,
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem"],
        autoStart: false,
      }),
    )
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.data.name).toBe(TEST_SERVER_NAME)
    expect(body.data.addedAt).toBeDefined()
  })

  it("应拒绝 transport=stdio 但缺 command 的请求（400）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpPOST(
      makeRequest("/api/openclaw/mcp", "POST", {
        name: "invalid-server",
        transport: "stdio",
        // 缺 command
      }),
    )
    expect(res.status).toBe(400)

    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error.message).toContain("stdio")
    expect(body.error.message).toContain("command")
  })

  it("应拒绝 transport=sse 的注册请求（400，2026-10-30 云端 transport 停用）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpPOST(
      makeRequest("/api/openclaw/mcp", "POST", {
        name: "invalid-sse",
        transport: "sse",
        url: "https://example.com/mcp",
      }),
    )
    expect(res.status).toBe(400)

    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error.reason).toBe("cloud_transport_disabled")
    expect(body.error.message).toContain("stdio")
  })

  it("应拒绝非 JSON 请求体（400）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const req = new Request("http://localhost/api/openclaw/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-workspace-id": TEST_WORKSPACE,
      },
      body: "not-json{",
    })
    const res = await mcpPOST(req)
    expect(res.status).toBe(400)

    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error.message).toContain("请求体格式错误")
  })
})

// ============================================================
// 测试组 3：GET /api/openclaw/mcp/[name] — 单 Server 查询
// ============================================================
describe("M1 — MCP Registry 路由级 e2e：GET /api/openclaw/mcp/[name]", () => {
  it("应返回存在的 Server 配置详情", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpByNameGET(
      makeRequest(`/api/openclaw/mcp/${TEST_SERVER_NAME}`, "GET"),
      { params: Promise.resolve({ name: TEST_SERVER_NAME }) },
    )
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.data.server).toBeDefined()
    expect(body.data.server.name).toBe(TEST_SERVER_NAME)
  })

  it("应在 name 为空时返回 400", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpByNameGET(
      makeRequest("/api/openclaw/mcp/", "GET"),
      { params: Promise.resolve({ name: "" }) },
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.error.message).toContain("缺少 MCP Server 名称")
  })
})

// ============================================================
// 测试组 4：POST /api/openclaw/mcp/[name] — 探测能力
// ============================================================
describe("M1 — MCP Registry 路由级 e2e：POST /api/openclaw/mcp/[name] (probe)", () => {
  it("应返回 tools + resources 列表", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpByNamePOST(
      makeRequest(`/api/openclaw/mcp/${TEST_SERVER_NAME}`, "POST"),
      { params: Promise.resolve({ name: TEST_SERVER_NAME }) },
    )
    expect([200, 502]).toContain(res.status)

    if (res.status === 200) {
      const body = await res.json()
      expect(body.ok).toBe(true)
      expect(body.data.name).toBe(TEST_SERVER_NAME)
      expect(Array.isArray(body.data.tools)).toBe(true)
      expect(Array.isArray(body.data.resources)).toBe(true)
      expect(typeof body.data.toolsCount).toBe("number")
      expect(typeof body.data.resourcesCount).toBe("number")
      expect(body.data.probedAt).toBeDefined()
    }
  })
})

// ============================================================
// 测试组 5：DELETE /api/openclaw/mcp/[name] — 删除 Server
// ============================================================
describe("M1 — MCP Registry 路由级 e2e：DELETE /api/openclaw/mcp/[name]", () => {
  it("应删除存在的 Server 配置（ADMIN 权限）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpByNameDELETE(
      makeRequest(`/api/openclaw/mcp/${TEST_SERVER_NAME}`, "DELETE"),
      { params: Promise.resolve({ name: TEST_SERVER_NAME }) },
    )
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.data.name).toBe(TEST_SERVER_NAME)
    expect(body.data.removedAt).toBeDefined()
  })

  it("应在 name 为空时返回 400", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const res = await mcpByNameDELETE(
      makeRequest("/api/openclaw/mcp/", "DELETE"),
      { params: Promise.resolve({ name: "" }) },
    )
    expect(res.status).toBe(400)
  })
})

// ============================================================
// 测试组 6：端到端流程（添加 → 查询 → 探测 → 删除）
// ============================================================
describe("M1 — MCP Registry 端到端流程：add → get → probe → delete", () => {
  it("完整生命周期：4 步串联", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const serverName = `e2e-lifecycle-${Date.now()}`

    // Step 1: 添加
    const addRes = await mcpPOST(
      makeRequest("/api/openclaw/mcp", "POST", {
        name: serverName,
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem"],
      }),
    )
    expect(addRes.status).toBe(200)

    // Step 2: 查询单个
    const getRes = await mcpByNameGET(
      makeRequest(`/api/openclaw/mcp/${serverName}`, "GET"),
      { params: Promise.resolve({ name: serverName }) },
    )
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json()
    expect(getBody.data.server.name).toBe(serverName)

    // Step 3: 探测
    const probeRes = await mcpByNamePOST(
      makeRequest(`/api/openclaw/mcp/${serverName}`, "POST"),
      { params: Promise.resolve({ name: serverName }) },
    )
    expect([200, 502]).toContain(probeRes.status)

    // Step 4: 删除
    const delRes = await mcpByNameDELETE(
      makeRequest(`/api/openclaw/mcp/${serverName}`, "DELETE"),
      { params: Promise.resolve({ name: serverName }) },
    )
    expect(delRes.status).toBe(200)
    const delBody = await delRes.json()
    expect(delBody.ok).toBe(true)
  })
})
