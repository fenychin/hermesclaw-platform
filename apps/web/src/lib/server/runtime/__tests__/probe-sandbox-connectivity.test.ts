import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  healthCheck: vi.fn(),
  readMemory: vi.fn(),
  createGatewayClient: vi.fn(),
  emitHeartbeatSample: vi.fn(),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/server/adapters/hermes/client", () => ({
  hermesClient: {
    healthCheck: mocks.healthCheck,
    readMemory: mocks.readMemory,
  },
}))
vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => ({
  createGatewayClient: mocks.createGatewayClient,
}))
vi.mock("../mock-heartbeat-emitter", () => ({
  emitHeartbeatSample: mocks.emitHeartbeatSample,
}))

const FIXED_NOW = Date.parse("2026-09-09T03:00:00.000Z")

function stubHermesHealthy(): void {
  mocks.healthCheck.mockResolvedValue({
    ok: true,
    latencyMs: 3,
    version: "0.21.0",
  })
  mocks.readMemory.mockResolvedValue({ content: "ok" })
}

function stubGatewayReachable(): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }))
}

function makeCliClient() {
  const client = {
    listMCPServers: vi.fn().mockResolvedValue("{}"),
    listSkills: vi.fn().mockResolvedValue({ skills: [{ name: "weather" }] }),
  }
  mocks.createGatewayClient.mockReturnValue(client)
  return client
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function loadModule() {
  return import("../runtime-heartbeat-emitter")
}

describe("probeSandboxConnectivity CLI 探测缓存与去重（超时修复回归）", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("CLI 探测超时提额至 30s：createGatewayClient 与 listSkills 均收到新超时", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    const { probeSandboxConnectivity } = await loadModule()

    await probeSandboxConnectivity()

    expect(mocks.createGatewayClient).toHaveBeenCalledWith({ timeoutMs: 30_000 })
    expect(client.listSkills).toHaveBeenCalledWith({ timeoutMs: 30_000 })
  })

  it("TTL 内重复探测命中缓存：不重复 spawn CLI，清单与耗时复用上次实测值", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    const { probeSandboxConnectivity } = await loadModule()

    const first = await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(1)
    expect(client.listSkills).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(30_000)

    const second = await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(1)
    expect(client.listSkills).toHaveBeenCalledTimes(1)
    expect(second.openclaw.mcpServers).toEqual(first.openclaw.mcpServers)
    expect(second.openclaw.skills).toEqual(first.openclaw.skills)
    expect(second.openclaw.cliLatencyMs).toBe(first.openclaw.cliLatencyMs)
    expect(second.openclaw.error).toBeNull()
  })

  it("并发探测共享 in-flight Promise：同时只 spawn 一组 CLI 子进程", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const mcpDef = deferred<string>()
    const skillsDef = deferred<{ skills: Array<{ name: string }> }>()
    const client = {
      listMCPServers: vi.fn().mockReturnValue(mcpDef.promise),
      listSkills: vi.fn().mockReturnValue(skillsDef.promise),
    }
    mocks.createGatewayClient.mockReturnValue(client)
    const { probeSandboxConnectivity } = await loadModule()

    const first = probeSandboxConnectivity()
    const second = probeSandboxConnectivity()
    mcpDef.resolve('{"servers":[{"name":"feishu"}]}')
    skillsDef.resolve({ skills: [{ name: "weather" }] })
    const [r1, r2] = await Promise.all([first, second])

    expect(client.listMCPServers).toHaveBeenCalledTimes(1)
    expect(client.listSkills).toHaveBeenCalledTimes(1)
    expect(r1.openclaw.mcpServers).toEqual([
      { name: "feishu", transport: undefined },
    ])
    expect(r2.openclaw.mcpServers).toEqual(r1.openclaw.mcpServers)
  })

  it("TTL 过期后重新探测：再次 spawn CLI 并刷新缓存", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    const { probeSandboxConnectivity } = await loadModule()

    await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(300_001)

    await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(2)
    expect(client.listSkills).toHaveBeenCalledTimes(2)
  })

  it("缓存命中标记：实时探测 cliCached=false，TTL 内复用 cliCached=true", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    const { probeSandboxConnectivity } = await loadModule()

    const first = await probeSandboxConnectivity()
    expect(first.openclaw.cliCached).toBe(false)

    const second = await probeSandboxConnectivity()
    expect(second.openclaw.cliCached).toBe(true)
    expect(client.listMCPServers).toHaveBeenCalledTimes(1)
  })

  it("技能清单保留 bundled/disabled 标记：UI 可区分内置技能与用户可同步技能", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = {
      listMCPServers: vi.fn().mockResolvedValue("{}"),
      listSkills: vi.fn().mockResolvedValue({
        skills: [
          { name: "weather", bundled: false, disabled: false },
          { name: "1password", bundled: true, disabled: false },
          { name: "legacy", bundled: false, disabled: true },
        ],
      }),
    }
    mocks.createGatewayClient.mockReturnValue(client)
    const { probeSandboxConnectivity } = await loadModule()

    const r = await probeSandboxConnectivity()

    expect(r.openclaw.skills).toEqual([
      { name: "weather", bundled: false, disabled: false },
      { name: "1password", bundled: true, disabled: false },
      { name: "legacy", bundled: false, disabled: true },
    ])
  })

  it("CLI 失败不缓存：下次探测立即重试以暴露最新故障", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    client.listMCPServers.mockRejectedValueOnce(new Error("命令超时 (30000ms)"))
    const { probeSandboxConnectivity } = await loadModule()

    const failed = await probeSandboxConnectivity()
    expect(failed.openclaw.error).toContain("命令超时")
    expect(failed.openclaw.mcpServers).toBeNull()

    const retried = await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(2)
    expect(retried.openclaw.error).toBeNull()
    expect(retried.openclaw.mcpServers).toEqual([])
  })

  it("mcp list --json 输出 Record<name, config> 字典形态：按条目展开为清单并写缓存（2026-09-10 预热死循环回归）", async () => {
    stubHermesHealthy()
    stubGatewayReachable()
    const client = makeCliClient()
    client.listMCPServers.mockResolvedValue(
      JSON.stringify({
        "Knowledge Graph Memory": { command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"], transport: "stdio" },
        Playwright: { command: "npx", args: ["-y", "@playwright/mcp"], transport: "stdio" },
      }),
    )
    const { probeSandboxConnectivity } = await loadModule()

    const result = await probeSandboxConnectivity()

    expect(result.openclaw.error).toBeNull()
    expect(result.openclaw.mcpServers).toEqual([
      { name: "Knowledge Graph Memory", transport: "stdio" },
      { name: "Playwright", transport: "stdio" },
    ])

    vi.advanceTimersByTime(30_000)
    await probeSandboxConnectivity()
    expect(client.listMCPServers).toHaveBeenCalledTimes(1)
  })
})
