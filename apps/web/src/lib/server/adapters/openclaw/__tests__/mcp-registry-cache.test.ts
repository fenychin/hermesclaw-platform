/**
 * MCPRegistryAdapter 查询缓存测试（P0-2：拆分 list/status TTL，刷新不默认触发全量 CLI 探测）
 *
 * 验证：
 *   1. listServers：5min TTL 内缓存命中，不重复 spawn CLI
 *   2. listServers：超过 5min TTL 后重新调用 gateway
 *   3. listServerStatus：30s TTL 内缓存命中，超过后重新探测
 *   4. addServer 成功后清空 list 缓存（下次查询取到新数据）
 *   5. removeServer 成功后清空 status 缓存
 *
 * 说明：isCacheEnabled() 懒检测 NODE_ENV / VITEST，此处通过 vi.stubEnv
 * 模拟生产环境启用缓存（vitest 默认 NODE_ENV=test 时缓存被禁用）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { GatewayClient } from "../gateway-client"
import { createMCPRegistryAdapter, invalidateMCPCaches, MCPRegistryAdapter } from "../mcp-registry"

type GatewayStub = {
  listMCPServers: ReturnType<typeof vi.fn>
  showMCPServer: ReturnType<typeof vi.fn>
  mcpStatus: ReturnType<typeof vi.fn>
  addMCPServer: ReturnType<typeof vi.fn>
  removeMCPServer: ReturnType<typeof vi.fn>
  probeMCPServer: ReturnType<typeof vi.fn>
  call: ReturnType<typeof vi.fn>
}

function makeStub(): { client: GatewayClient; stub: GatewayStub; adapter: MCPRegistryAdapter } {
  const stub: GatewayStub = {
    listMCPServers: vi.fn(),
    showMCPServer: vi.fn(),
    mcpStatus: vi.fn(),
    addMCPServer: vi.fn(),
    removeMCPServer: vi.fn(),
    probeMCPServer: vi.fn(),
    call: vi.fn(),
  }
  const client = new GatewayClient({ timeoutMs: 1000 })
  ;(client as unknown as GatewayStub).listMCPServers = stub.listMCPServers
  ;(client as unknown as GatewayStub).showMCPServer = stub.showMCPServer
  ;(client as unknown as GatewayStub).mcpStatus = stub.mcpStatus
  ;(client as unknown as GatewayStub).addMCPServer = stub.addMCPServer
  ;(client as unknown as GatewayStub).removeMCPServer = stub.removeMCPServer
  ;(client as unknown as GatewayStub).probeMCPServer = stub.probeMCPServer
  ;(client as unknown as GatewayStub).call = stub.call
  return { client, stub, adapter: createMCPRegistryAdapter(client) }
}

describe("MCPRegistryAdapter — P0-2 查询缓存", () => {
  beforeEach(() => {
    // 模拟生产环境启用缓存（vitest 默认 NODE_ENV=test + VITEST → 缓存禁用）
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("VITEST", "")
    // 清空模块级缓存，避免用例间互相污染
    invalidateMCPCaches()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  describe("listServers — 配置列表缓存（TTL 5min）", () => {
    it("TTL 内第二次调用不重复 spawn CLI（缓存命中）", async () => {
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio" }] })
      )

      const first = await adapter.listServers()
      expect(first).toHaveLength(1)
      expect(stub.listMCPServers).toHaveBeenCalledTimes(1)

      const second = await adapter.listServers()
      expect(second).toHaveLength(1)
      expect(second[0].name).toBe("a")
      // 未再次调用 gateway → 命中缓存
      expect(stub.listMCPServers).toHaveBeenCalledTimes(1)
    })

    it("超过 5min TTL 后重新调用 gateway", async () => {
      vi.useFakeTimers()
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio" }] })
      )

      await adapter.listServers()
      expect(stub.listMCPServers).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(5 * 60 * 1000 + 1)
      await adapter.listServers()
      expect(stub.listMCPServers).toHaveBeenCalledTimes(2)
    })

    it("addServer 成功后清空 list 缓存 → 下次 listServers 重新查询", async () => {
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "old", transport: "stdio" }] })
      )
      stub.addMCPServer.mockResolvedValue("ok")

      await adapter.listServers()
      expect(stub.listMCPServers).toHaveBeenCalledTimes(1)

      await adapter.addServer({ name: "new", transport: "stdio", command: "bin" })
      expect(await adapter.listServers()).toHaveLength(1)
      expect(stub.listMCPServers).toHaveBeenCalledTimes(2) // 失效后重新查询
    })
  })

  describe("listServerStatus — 连接状态缓存（TTL 30s）", () => {
    it("30s TTL 内缓存命中，超过后重新探测", async () => {
      vi.useFakeTimers()
      const { adapter, stub } = makeStub()
      stub.mcpStatus.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio", connected: true }] })
      )

      await adapter.listServerStatus()
      expect(stub.mcpStatus).toHaveBeenCalledTimes(1)

      await adapter.listServerStatus()
      expect(stub.mcpStatus).toHaveBeenCalledTimes(1) // TTL 内命中

      vi.advanceTimersByTime(30 * 1000 + 1)
      await adapter.listServerStatus()
      expect(stub.mcpStatus).toHaveBeenCalledTimes(2) // 过期重探
    })

    it("removeServer 成功后清空 status 缓存 → 下次 listServerStatus 重新探测", async () => {
      const { adapter, stub } = makeStub()
      stub.mcpStatus.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio", connected: true }] })
      )
      stub.removeMCPServer.mockResolvedValue("ok")

      await adapter.listServerStatus()
      expect(stub.mcpStatus).toHaveBeenCalledTimes(1)

      await adapter.removeServer("a")
      await adapter.listServerStatus()
      expect(stub.mcpStatus).toHaveBeenCalledTimes(2) // 失效后重新探测
    })
  })

  describe("getListServersError — 结构化 Gateway 可达性上报（P1）", () => {
    it("成功查询 → null（可达）", async () => {
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio" }] })
      )

      await adapter.listServers()
      expect(adapter.getListServersError()).toBeNull()
    })

    it("Gateway 抛错 → 返回错误信息（不可达）", async () => {
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockRejectedValue(new Error("spawn ENOENT"))

      await adapter.listServers()
      expect(adapter.getListServersError()).toContain("ENOENT")
    })

    it("TTL 缓存命中不改变可达性（保持 null = 可达）", async () => {
      vi.useFakeTimers()
      const { adapter, stub } = makeStub()
      stub.listMCPServers.mockResolvedValue(
        JSON.stringify({ servers: [{ name: "a", transport: "stdio" }] })
      )

      await adapter.listServers()
      expect(adapter.getListServersError()).toBeNull()
      // 缓存命中：不再调用 gateway，错误状态保持 null
      await adapter.listServers()
      expect(stub.listMCPServers).toHaveBeenCalledTimes(1)
      expect(adapter.getListServersError()).toBeNull()
    })
  })
})
