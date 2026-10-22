import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  IntegrationError,
  getCircuitState,
  resetCircuitState,
  runIntegrationCall,
  validateIntegrationDescriptor,
  withTimeout,
} from "../resilience"

describe("B11 第三方集成韧性层", () => {
  beforeEach(() => resetCircuitState())

  it("withTimeout：超时抛可重试 IntegrationError", async () => {
    await expect(withTimeout(new Promise(() => {}), 20, "test.integration")).rejects.toMatchObject({
      code: "INTEGRATION_TIMEOUT",
      retryable: true,
    })
  })

  it("runIntegrationCall：可重试错误按退避重试后成功", async () => {
    let attempts = 0
    const result = await runIntegrationCall(
      "connector.test",
      async () => {
        attempts += 1
        if (attempts < 3) throw new IntegrationError({ code: "ECONNRESET", message: "reset", integration: "connector.test", retryable: true })
        return "ok"
      },
      { key: "connector.test", retries: 2, backoffMs: 1, timeoutMs: 500 },
    )
    expect(result).toBe("ok")
    expect(attempts).toBe(3)
  })

  it("runIntegrationCall：不可重试错误不重试", async () => {
    const fn = vi.fn(async () => {
      throw new IntegrationError({ code: "BAD_REQUEST", message: "bad", integration: "skill.test", retryable: false })
    })
    await expect(runIntegrationCall("skill.test", fn, { key: "skill.test", retries: 3 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("连续失败达到阈值后熔断，冷却期内拒绝调用", async () => {
    const failing = async () => {
      throw new IntegrationError({ code: "DOWN", message: "down", integration: "plugin.test", retryable: false })
    }
    for (let i = 0; i < 2; i++) {
      await expect(
        runIntegrationCall("plugin.test", failing, { key: "plugin.test", failureThreshold: 2, retries: 0, cooldownMs: 60_000 }),
      ).rejects.toThrow()
    }
    await expect(
      runIntegrationCall("plugin.test", failing, { key: "plugin.test", failureThreshold: 2, retries: 0, cooldownMs: 60_000 }),
    ).rejects.toMatchObject({ code: "INTEGRATION_CIRCUIT_OPEN" })
    const state = getCircuitState("plugin.test")
    expect(state.failures).toBeGreaterThanOrEqual(2)
    expect(state.openedAt).not.toBeNull()
  })

  it("成功调用后重置熔断状态", async () => {
    await runIntegrationCall("mcp.test", async () => "ok", { key: "mcp.test", retries: 0 })
    const state = getCircuitState("mcp.test")
    expect(state.successes).toBe(1)
    expect(state.failures).toBe(0)
  })

  it("描述符校验：合法 MCP/Connector 通过，非法结构拒绝", () => {
    expect(
      validateIntegrationDescriptor({ id: "mcp-weather", name: "Weather", version: "1.0.0", kind: "mcp", command: "npx" }),
    ).toEqual({ ok: true, errors: [] })
    expect(
      validateIntegrationDescriptor({ id: "conn-http", name: "HTTP", version: "1.0.0", kind: "connector", endpoint: "https://example.com" }),
    ).toEqual({ ok: true, errors: [] })
    const bad = validateIntegrationDescriptor({ id: "bad id!", name: "", version: "x", kind: "unknown" })
    expect(bad.ok).toBe(false)
    expect(bad.errors.length).toBeGreaterThanOrEqual(3)
  })
})
