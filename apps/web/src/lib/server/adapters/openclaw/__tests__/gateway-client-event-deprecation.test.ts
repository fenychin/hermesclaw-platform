/**
 * GatewayClient 事件订阅弃用兜底测试（M11.2 / Capability #2）
 *
 * 覆盖：
 * - production 模式下 onGatewayEvent 抛 Error（含可操作的 nextStep 含义）
 * - production 模式下 offGatewayEvent 抛 Error
 * - dev / test 模式下保留 console.warn 行为，不抛错
 *
 * 策略：临时修改 process.env.NODE_ENV（vi.stubEnv / vi.unstubAll）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

describe("GatewayClient 事件订阅（M11.2 production 兜底）", () => {
  const originalEnv = process.env.NODE_ENV

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    process.env.NODE_ENV = originalEnv
    vi.restoreAllMocks()
  })

  it("production 模式下 onGatewayEvent 抛 Error", async () => {
    process.env.NODE_ENV = "production"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    expect(() => {
      client.onGatewayEvent("execution_event", () => {})
    }).toThrow(/onGatewayEvent 在当前 CLI bridge 模式下不可用/)
    expect(() => {
      client.onGatewayEvent("execution_event", () => {})
    }).toThrow(/WebSocket 直连/)
  })

  it("production 模式下 offGatewayEvent 抛 Error", async () => {
    process.env.NODE_ENV = "production"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    expect(() => {
      client.offGatewayEvent("execution_event", () => {})
    }).toThrow(/offGatewayEvent 在当前 CLI bridge 模式下不可用/)
  })

  it("dev / test 模式下 onGatewayEvent 不抛错，仅 console.warn", async () => {
    process.env.NODE_ENV = "test"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    const handler = () => {}
    expect(() => {
      client.onGatewayEvent("execution_event", handler)
    }).not.toThrow()

    // 验证 console.warn 被调用（dev/test 模式保留警告行为）
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringMatching(/CLI bridge 模式不支持事件监听/),
    )
  })

  it("dev / test 模式下 offGatewayEvent 不抛错", async () => {
    process.env.NODE_ENV = "test"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    expect(() => {
      client.offGatewayEvent("execution_event", () => {})
    }).not.toThrow()
  })

  it("production 模式下抛错的 message 包含 SSE polling 替代方案", async () => {
    process.env.NODE_ENV = "production"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    try {
      client.onGatewayEvent("execution_event", () => {})
      expect.unreachable("应该抛错")
    } catch (err: any) {
      expect(err.message).toMatch(/SSE polling/)
      expect(err.message).toMatch(/WebSocket 直连/)
    }
  })

  it("客户端其他方法（如 call / health）在 production 下仍可用", async () => {
    process.env.NODE_ENV = "production"

    const { GatewayClient } = await import("../gateway-client")
    const client = new GatewayClient({ timeoutMs: 1000 })

    // call() 单参签名保留
    expect(typeof client.call).toBe("function")
    expect(client.call.length).toBe(1) // 单参

    // connect / disconnect / getState 等其他方法不受影响
    expect(typeof client.connect).toBe("function")
    expect(typeof client.disconnect).toBe("function")
    expect(typeof client.getState).toBe("function")
    expect(client.getState()).toBe("disconnected")
  })
})