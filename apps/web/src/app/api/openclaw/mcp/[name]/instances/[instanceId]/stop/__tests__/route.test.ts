/**
 * P0-2 回归测试：POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop
 *
 * 验证点：
 *   1. 正常停止实例成功 → 200，返回 instanceId/serverId/stoppedAt
 *   2. 仅停止实例，不删除 Server 配置（断言 stopMcpInstance 被调用，而非 deleteMcpServer）
 *   3. 跨 Server 误停防御：instance.serverId !== name → 400
 *   4. 实例不存在 → 404
 *   5. stopMcpInstance 返回失败 → 400
 *   6. 内部异常 → 500
 */

// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

const mocks = vi.hoisted(() => ({
  listMcpInstances: vi.fn(),
  stopMcpInstance: vi.fn(),
  actorFromSession: vi.fn(),
}))

vi.mock("@/lib/server/adapters/openclaw/mcp-registry", () => ({
  listMcpInstances: mocks.listMcpInstances,
  stopMcpInstance: mocks.stopMcpInstance,
}))

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: mocks.actorFromSession,
}))

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => handler,
}))

function buildRouteCtx(name: string, instanceId: string) {
  return {
    params: Promise.resolve({ name, instanceId }),
  }
}

describe("POST /api/openclaw/mcp/[name]/instances/[instanceId]/stop", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.actorFromSession.mockResolvedValue("u-admin-001")
  })

  it("P0-2 核心断言：正常停止实例成功 → 200", async () => {
    const instances = [
      { instanceId: "inst-1", serverId: "server-A", pid: 1234, uptime: 600 },
    ]
    mocks.listMcpInstances.mockResolvedValue(instances)
    mocks.stopMcpInstance.mockResolvedValue({ ok: true })

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    const req = new Request("http://localhost/api/openclaw/mcp/server-A/instances/inst-1/stop", {
      method: "POST",
    })

    const res = await POST(req, ctx, buildRouteCtx("server-A", "inst-1"))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.data.instanceId).toBe("inst-1")
    expect(body.data.serverId).toBe("server-A")
    expect(body.data.stoppedAt).toBeDefined()

    // 断言调用的是 stopMcpInstance（停止单实例），而非 deleteMcpServer（删除 Server 配置）
    expect(mocks.stopMcpInstance).toHaveBeenCalledWith("inst-1", "u-admin-001")
    expect(mocks.stopMcpInstance).toHaveBeenCalledTimes(1)
  })

  it("P0-2 核心断言：仅停止实例，不删除 Server 配置（stopMcpInstance 被调用）", async () => {
    mocks.listMcpInstances.mockResolvedValue([
      { instanceId: "inst-1", serverId: "server-A", pid: 1234 },
    ])
    mocks.stopMcpInstance.mockResolvedValue({ ok: true })

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    await POST(
      new Request("http://localhost/api/openclaw/mcp/server-A/instances/inst-1/stop", { method: "POST" }),
      ctx,
      buildRouteCtx("server-A", "inst-1"),
    )

    // 确认调用了 stopMcpInstance（专用停止单实例函数）
    expect(mocks.stopMcpInstance).toHaveBeenCalled()
  })

  it("跨 Server 误停防御：instance.serverId !== name → 400", async () => {
    // 实例属于 server-B，但路径参数是 server-A
    mocks.listMcpInstances.mockResolvedValue([
      { instanceId: "inst-1", serverId: "server-B", pid: 1234 },
    ])

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    const res = await POST(
      new Request("http://localhost/api/openclaw/mcp/server-A/instances/inst-1/stop", { method: "POST" }),
      ctx,
      buildRouteCtx("server-A", "inst-1"),
    )
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.ok).toBe(false)
    expect(body.error.message).toMatch(/不属于 Server/)
    expect(body.error.reason).toMatch(/server-B ≠ name=server-A/)

    // 误停防御：不应调用 stopMcpInstance
    expect(mocks.stopMcpInstance).not.toHaveBeenCalled()
  })

  it("实例不存在 → 404", async () => {
    mocks.listMcpInstances.mockResolvedValue([])

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    const res = await POST(
      new Request("http://localhost/api/openclaw/mcp/server-A/instances/nonexistent/stop", { method: "POST" }),
      ctx,
      buildRouteCtx("server-A", "nonexistent"),
    )
    const body = await res.json()

    expect(res.status).toBe(404)
    expect(body.ok).toBe(false)
    expect(body.error.message).toMatch(/不存在/)
    expect(mocks.stopMcpInstance).not.toHaveBeenCalled()
  })

  it("stopMcpInstance 返回失败 → 400", async () => {
    mocks.listMcpInstances.mockResolvedValue([
      { instanceId: "inst-1", serverId: "server-A", pid: 1234 },
    ])
    mocks.stopMcpInstance.mockResolvedValue({ ok: false, error: "进程已退出" })

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    const res = await POST(
      new Request("http://localhost/api/openclaw/mcp/server-A/instances/inst-1/stop", { method: "POST" }),
      ctx,
      buildRouteCtx("server-A", "inst-1"),
    )
    const body = await res.json()

    expect(res.status).toBe(400)
    expect(body.ok).toBe(false)
    expect(body.error.message).toMatch(/停止实例.*失败/)
    expect(body.error.reason).toBe("进程已退出")
  })

  it("内部异常 → 500", async () => {
    mocks.listMcpInstances.mockRejectedValue(new Error("数据库连接失败"))

    const ctx = { workspaceId: "ws-1", userId: "u-1", role: "ADMIN" }
    const res = await POST(
      new Request("http://localhost/api/openclaw/mcp/server-A/instances/inst-1/stop", { method: "POST" }),
      ctx,
      buildRouteCtx("server-A", "inst-1"),
    )
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.ok).toBe(false)
    expect(body.error.message).toMatch(/停止 MCP 实例失败/)
    expect(body.error.reason).toMatch(/数据库连接失败/)
  })
})
