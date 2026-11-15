/**
 * MCPRegistryAdapter 调用类型契约测试
 *
 * 验证 MCPRegistryAdapter 在 M11.2 #7 修复后，所有 6 个曾触发 TS2554 的方法
 * （listServers / getServer / listServerStatus / addServer / removeServer /
 * probeServer）都正确委托给 GatewayClient 的对应具体方法（listMCPServers /
 * showMCPServer / mcpStatus / addMCPServer / removeMCPServer / probeMCPServer），
 * 而不是泛型 `gateway.call(method, params)`（后者是单参签名）。
 *
 * 这些测试是类型 + 行为双重契约：
 * - 类型层：编译期保证 `gateway.showMCPServer(name)` 不报 TS2554 错误
 * - 行为层：断言每个方法被调用时 GatewayClient 的对应具体方法被以正确参数调用
 *
 * 不真 spawn openclaw CLI：mock GatewayClient 的具体方法，验证
 * MCPRegistryAdapter 正确委托。
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { GatewayClient } from "../gateway-client"
import {
  MCPRegistryAdapter,
  createMCPRegistryAdapter,
} from "../mcp-registry"

type GatewayStub = {
  listMCPServers: ReturnType<typeof vi.fn>
  showMCPServer: ReturnType<typeof vi.fn>
  mcpStatus: ReturnType<typeof vi.fn>
  addMCPServer: ReturnType<typeof vi.fn>
  removeMCPServer: ReturnType<typeof vi.fn>
  probeMCPServer: ReturnType<typeof vi.fn>
  // 用法参考
  call: ReturnType<typeof vi.fn>
}

function makeStub(): { client: GatewayClient; stub: GatewayStub } {
  const stub: GatewayStub = {
    listMCPServers: vi.fn(),
    showMCPServer: vi.fn(),
    mcpStatus: vi.fn(),
    addMCPServer: vi.fn(),
    removeMCPServer: vi.fn(),
    probeMCPServer: vi.fn(),
    call: vi.fn(),
  }
  // 将 stub 直接挂在真实 client 实例上，绕过构造逻辑（mock 全部方法）
  const client = new GatewayClient({ timeoutMs: 1000 })
  ;(client as unknown as GatewayStub).listMCPServers = stub.listMCPServers
  ;(client as unknown as GatewayStub).showMCPServer = stub.showMCPServer
  ;(client as unknown as GatewayStub).mcpStatus = stub.mcpStatus
  ;(client as unknown as GatewayStub).addMCPServer = stub.addMCPServer
  ;(client as unknown as GatewayStub).removeMCPServer = stub.removeMCPServer
  ;(client as unknown as GatewayStub).probeMCPServer = stub.probeMCPServer
  ;(client as unknown as GatewayStub).call = stub.call
  return { client, stub }
}

describe("MCPRegistryAdapter — M11.2 #7 调用契约", () => {
  let client: GatewayClient
  let stub: GatewayStub
  let adapter: MCPRegistryAdapter

  beforeEach(() => {
    const s = makeStub()
    client = s.client
    stub = s.stub
    adapter = createMCPRegistryAdapter(client)
  })

  describe("listServers — 调用 GatewayClient.listMCPServers", () => {
    it("成功路径：stdout 含 JSON → 返回解析后的 servers 列表", async () => {
      const fakeStdout = JSON.stringify({
        servers: [
          { name: "alpha", transport: "stdio", command: "alpha-bin" },
          { name: "beta", transport: "sse", url: "https://example.com/sse" },
        ],
      })
      stub.listMCPServers.mockResolvedValue(fakeStdout)

      const result = await adapter.listServers()
      expect(result).toHaveLength(2)
      expect(result[0].name).toBe("alpha")
      expect(result[0].transport).toBe("stdio")
      expect(result[1].name).toBe("beta")
      expect(result[1].url).toBe("https://example.com/sse")
      expect(stub.listMCPServers).toHaveBeenCalledWith()
    })

    it("stdout 为空 → 返回空数组（容错）", async () => {
      stub.listMCPServers.mockResolvedValue("")
      const result = await adapter.listServers()
      expect(result).toEqual([])
    })

    it("stdout 不是 JSON → 返回空数组（容错）", async () => {
      stub.listMCPServers.mockResolvedValue("no json here")
      const result = await adapter.listServers()
      expect(result).toEqual([])
    })

    it("CLI 抛错 → 返回空数组 + 错误日志", async () => {
      stub.listMCPServers.mockRejectedValue(new Error("spawn ENOENT"))
      const result = await adapter.listServers()
      expect(result).toEqual([])
    })
  })

  describe("getServer — 调用 GatewayClient.showMCPServer", () => {
    it("成功路径：返回 name 非空 → 解析配置", async () => {
      const fakeStdout = JSON.stringify({
        name: "alpha",
        transport: "stdio",
        command: "alpha-bin",
        args: ["--port", "8080"],
      })
      stub.showMCPServer.mockResolvedValue(fakeStdout)

      const result = await adapter.getServer("alpha")
      expect(result).not.toBeNull()
      expect(result?.name).toBe("alpha")
      expect(result?.command).toBe("alpha-bin")
      expect(result?.args).toEqual(["--port", "8080"])
      expect(stub.showMCPServer).toHaveBeenCalledWith("alpha")
    })

    it("stdout 为空 → 返回 null（容错）", async () => {
      stub.showMCPServer.mockResolvedValue("")
      const result = await adapter.getServer("missing")
      expect(result).toBeNull()
    })

    it("解析后无 name 字段 → 用入参回填 name（CLI mcp show 不回显 name）", async () => {
      stub.showMCPServer.mockResolvedValue(JSON.stringify({ transport: "stdio" }))
      const result = await adapter.getServer("noname")
      expect(result).not.toBeNull()
      expect(result?.name).toBe("noname")
      expect(result?.transport).toBe("stdio")
    })

    it("CLI 抛错 → 返回 null + 错误日志", async () => {
      stub.showMCPServer.mockRejectedValue(new Error("not found"))
      const result = await adapter.getServer("x")
      expect(result).toBeNull()
    })
  })

  describe("listServerStatus — 调用 GatewayClient.mcpStatus", () => {
    it("成功路径：返回所有 server 状态", async () => {
      const fakeStdout = JSON.stringify({
        servers: [
          { name: "a", transport: "stdio", connected: true, toolsCount: 5 },
          { name: "b", transport: "sse", connected: false, error: "timeout" },
        ],
      })
      stub.mcpStatus.mockResolvedValue(fakeStdout)

      const result = await adapter.listServerStatus()
      expect(result).toHaveLength(2)
      expect(result[0].connected).toBe(true)
      expect(result[0].toolsCount).toBe(5)
      expect(result[1].connected).toBe(false)
      expect(result[1].error).toBe("timeout")
      expect(stub.mcpStatus).toHaveBeenCalledWith()
    })

    it("stdout 不含 servers 字段 → 返回空数组", async () => {
      stub.mcpStatus.mockResolvedValue(JSON.stringify({ foo: "bar" }))
      const result = await adapter.listServerStatus()
      expect(result).toEqual([])
    })

    it("CLI 抛错 → 返回空数组", async () => {
      stub.mcpStatus.mockRejectedValue(new Error("timeout"))
      const result = await adapter.listServerStatus()
      expect(result).toEqual([])
    })
  })

  describe("addServer — 调用 GatewayClient.addMCPServer", () => {
    it("完整参数透传：name + transport + command + args + env + includeTools + excludeTools + autoStart", async () => {
      stub.addMCPServer.mockResolvedValue("ok mcp add")
      const result = await adapter.addServer({
        name: "github",
        transport: "stdio",
        command: "gh-mcp",
        args: ["--verbose"],
        env: { GH_TOKEN: "gh-123" },
        includeTools: ["repo", "issue"],
        excludeTools: ["secret"],
        autoStart: true,
      })
      expect(result.ok).toBe(true)
      expect(stub.addMCPServer).toHaveBeenCalledWith(
        "github",
        "stdio",
        "gh-mcp",
        ["--verbose"],
        undefined,
        { GH_TOKEN: "gh-123" },
        ["repo", "issue"],
        ["secret"],
        true
      )
    })

    it("secrets 与 env 合并：env + secrets → addMCPServer 接收合并后 env", async () => {
      stub.addMCPServer.mockResolvedValue("ok")
      const result = await adapter.addServer(
        {
          name: "alpha",
          transport: "stdio",
          env: { ALPHA_KEY: "from-config" },
        },
        { SECRET_KEY: "from-db" }
      )
      expect(result.ok).toBe(true)
      expect(stub.addMCPServer).toHaveBeenCalledWith(
        "alpha",
        "stdio",
        undefined,
        undefined,
        undefined,
        { ALPHA_KEY: "from-config", SECRET_KEY: "from-db" },
        undefined,
        undefined,
        undefined
      )
    })

    it("sse transport + url → addMCPServer 接收 url", async () => {
      stub.addMCPServer.mockResolvedValue("ok")
      const result = await adapter.addServer({
        name: "beta",
        transport: "sse",
        url: "https://example.com/sse",
      })
      expect(result.ok).toBe(true)
      expect(stub.addMCPServer).toHaveBeenCalledWith(
        "beta",
        "sse",
        undefined,
        undefined,
        "https://example.com/sse",
        undefined,
        undefined,
        undefined,
        undefined
      )
    })

    it("CLI 抛错 → ok=false + 业务翻译错误信息", async () => {
      stub.addMCPServer.mockRejectedValue(new Error("spawn ENOENT"))
      const result = await adapter.addServer({
        name: "x",
        transport: "stdio",
      })
      expect(result.ok).toBe(false)
      expect(result.error).toContain("添加 MCP Server x 失败")
      expect(result.error).toContain("spawn ENOENT")
    })
  })

  describe("removeServer — 调用 GatewayClient.removeMCPServer", () => {
    it("成功路径 → ok=true", async () => {
      stub.removeMCPServer.mockResolvedValue("removed")
      const result = await adapter.removeServer("alpha")
      expect(result.ok).toBe(true)
      expect(stub.removeMCPServer).toHaveBeenCalledWith("alpha")
    })

    it("失败路径 → ok=false + 业务翻译", async () => {
      stub.removeMCPServer.mockRejectedValue(new Error("not found"))
      const result = await adapter.removeServer("alpha")
      expect(result.ok).toBe(false)
      expect(result.error).toContain("删除 MCP Server alpha 失败")
      expect(result.error).toContain("not found")
    })
  })

  describe("probeServer — 调用 GatewayClient.probeMCPServer", () => {
    it("成功路径：返回 tools + resources", async () => {
      const fakeStdout = JSON.stringify({
        tools: [
          { name: "fetch_url", description: "fetch a URL" },
          { name: "search" },
        ],
        resources: [
          { uri: "file:///tmp/data.json", name: "data" },
        ],
      })
      stub.probeMCPServer.mockResolvedValue(fakeStdout)

      const result = await adapter.probeServer("alpha")
      expect(result).not.toBeNull()
      expect(result?.name).toBe("alpha")
      expect(result?.tools).toHaveLength(2)
      expect(result?.tools[0].name).toBe("fetch_url")
      expect(result?.resources).toHaveLength(1)
      expect(result?.resources[0].uri).toBe("file:///tmp/data.json")
      expect(stub.probeMCPServer).toHaveBeenCalledWith("alpha", 60000)
    })

    it("stdout 为空 → 返回 name + 空清单（容错）", async () => {
      stub.probeMCPServer.mockResolvedValue("")
      const result = await adapter.probeServer("beta")
      expect(result).toEqual({ name: "beta", tools: [], resources: [] })
    })

    it("CLI 抛错 → 返回 null", async () => {
      stub.probeMCPServer.mockRejectedValue(new Error("timeout"))
      const result = await adapter.probeServer("x")
      expect(result).toBeNull()
    })
  })

  describe("回归保护：M11.2 #7 修复的 6 个方法不再调用 gateway.call 双参", () => {
    // 关键回归保护：M11.2 #7 修复前，4 个方法（getServer/addServer/removeServer/probeServer）
    // 调用 gateway.call("method", params) 双参，导致 TS2554。修复后必须调用
    // GatewayClient 的具体方法，不再触碰 gateway.call 双参/三参。
    it("listServers / getServer / listServerStatus / addServer / removeServer / probeServer 均不调用 gateway.call 双参/三参", async () => {
      // 6 个方法的 stub 都设置为返回有效 stdout（让解析路径走到 JSON.parse）
      stub.listMCPServers.mockResolvedValue(JSON.stringify({ servers: [] }))
      stub.showMCPServer.mockResolvedValue(JSON.stringify({ name: "x", transport: "stdio" }))
      stub.mcpStatus.mockResolvedValue(JSON.stringify({ servers: [] }))
      stub.addMCPServer.mockResolvedValue("")
      stub.removeMCPServer.mockResolvedValue("")
      stub.probeMCPServer.mockResolvedValue(JSON.stringify({ tools: [], resources: [] }))

      await adapter.listServers()
      await adapter.getServer("x")
      await adapter.listServerStatus()
      await adapter.addServer({ name: "x", transport: "stdio" })
      await adapter.removeServer("x")
      await adapter.probeServer("x")

      // gateway.call 不应被调用（M11.2 #7 修复后所有 6 个方法委托给具体方法）
      expect(stub.call).not.toHaveBeenCalled()
    })
  })
})

/**
 * 2026-11-15 安装修复回归：
 * OpenClaw 2026.11+ 在网关运行时拒绝 CLI `mcp add/unset`（独占离线状态所有权），
 * MCP 注册必须优先走网关在线配置通道（config.get + config.patch）。
 */
describe("MCPRegistryAdapter — 网关在线配置写入（安装修复）", () => {
  type OnlineStub = {
    isOnlineConfigAvailable: ReturnType<typeof vi.fn>
    getGatewayConfig: ReturnType<typeof vi.fn>
    patchGatewayConfig: ReturnType<typeof vi.fn>
    addMCPServer: ReturnType<typeof vi.fn>
    removeMCPServer: ReturnType<typeof vi.fn>
  }

  function makeOnlineStub(available = true): { adapter: MCPRegistryAdapter; stub: OnlineStub } {
    const stub: OnlineStub = {
      isOnlineConfigAvailable: vi.fn().mockReturnValue(available),
      getGatewayConfig: vi.fn().mockResolvedValue({
        hash: "hash-1",
        config: { mcp: { servers: { existing: { transport: "stdio", args: ["-y"] } } } },
      }),
      patchGatewayConfig: vi.fn().mockResolvedValue({ changedPaths: [] }),
      addMCPServer: vi.fn().mockResolvedValue("ok"),
      removeMCPServer: vi.fn().mockResolvedValue("ok"),
    }
    const adapter = createMCPRegistryAdapter(stub as unknown as GatewayClient)
    return { adapter, stub }
  }

  it("在线通道可用 → config.patch 写入 mcp.servers，不调用 CLI mcp add", async () => {
    const { adapter, stub } = makeOnlineStub()

    const result = await adapter.addServer(
      { name: "orrix-wecom", transport: "stdio", command: "node", args: ["/app/x.mjs"] },
      { WECOM_CORP_ID: "corp" },
    )

    expect(result.ok).toBe(true)
    expect(stub.addMCPServer).not.toHaveBeenCalled()
    expect(stub.patchGatewayConfig).toHaveBeenCalledTimes(1)
    const [patch] = stub.patchGatewayConfig.mock.calls[0]
    expect(patch).toMatchObject({
      mcp: {
        servers: {
          "orrix-wecom": {
            transport: "stdio",
            command: "node",
            args: ["/app/x.mjs"],
            env: { WECOM_CORP_ID: "corp" },
          },
        },
      },
    })
  })

  it("在线通道不可用（网关未启用）→ 回退 CLI mcp add", async () => {
    const { adapter, stub } = makeOnlineStub(false)

    const result = await adapter.addServer({ name: "alpha", transport: "stdio", command: "bin" })

    expect(result.ok).toBe(true)
    expect(stub.patchGatewayConfig).not.toHaveBeenCalled()
    expect(stub.addMCPServer).toHaveBeenCalledTimes(1)
  })

  it("在线写入失败 + CLI 失败 → 错误信息同时携带两条失败原因", async () => {
    const { adapter, stub } = makeOnlineStub()
    stub.patchGatewayConfig.mockRejectedValue(new Error("missing scope: operator.admin"))
    stub.addMCPServer.mockRejectedValue(new Error("Cannot admit mcp set"))

    const result = await adapter.addServer({ name: "alpha", transport: "stdio" })

    expect(result.ok).toBe(false)
    expect(result.error).toContain("Cannot admit mcp set")
    expect(result.error).toContain("在线写入同样失败")
    expect(result.error).toContain("missing scope")
  })

  it("删除：先取快照，再以 null 删除并声明内部数组 replacePaths", async () => {
    const { adapter, stub } = makeOnlineStub()
    stub.getGatewayConfig.mockResolvedValue({
      hash: "hash-2",
      config: {
        mcp: {
          servers: {
            existing: { transport: "stdio", args: ["-y"], toolFilter: { include: ["repo"] } },
          },
        },
      },
    })

    const result = await adapter.removeServer("existing")

    expect(result.ok).toBe(true)
    expect(stub.removeMCPServer).not.toHaveBeenCalled()
    const [patch, opts] = stub.patchGatewayConfig.mock.calls[0]
    expect(patch).toEqual({ mcp: { servers: { existing: null } } })
    expect(opts.baseHash).toBe("hash-2")
    expect(opts.replacePaths).toEqual([
      "mcp.servers.existing.args",
      "mcp.servers.existing.toolFilter.include",
    ])
  })
})