/**
 * ExecutionEventAdapter production 模式禁用回归测试
 *
 * 验证目标：
 * 1. NODE_ENV=production 时，ExecutionEventAdapter.start() 立即抛错
 * 2. NODE_ENV=development 时，ExecutionEventAdapter.start() 不抛错（保留原行为）
 * 3. NODE_ENV=test 时，ExecutionEventAdapter.start() 不抛错
 * 4. 文件头包含 @deprecated JSDoc 注释
 *
 * 上下文：
 * - 此 Adapter 设计意图是替换 Mock 真实流，从未在生产路径激活
 * - 待 OpenClaw Gateway WebSocket 直连落地（M7+）后重写
 * - 当前阶段仅保留 dev/test 行为以验证映射语义
 */

// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { WEB_ROOT } from "@/test/app-root"

class MockGatewayClient {
  private handlers = new Map<string, Array<(event: string, payload: unknown) => void>>()

  onGatewayEvent(event: string, handler: (event: string, payload: unknown) => void): void {
    if (!this.handlers.has(event)) this.handlers.set(event, [])
    this.handlers.get(event)!.push(handler)
  }

  offGatewayEvent(): void {
    // no-op for tests
  }

  getState = () => "connected" as const
}

describe("ExecutionEventAdapter production 模式禁用（M11.2 #4.3 修复回归）", () => {
  const adapterPath = resolve(
    WEB_ROOT,
    "src/lib/server/adapters/openclaw/execution-event-adapter.ts",
  )
  let originalNodeEnv: string | undefined

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV
  })

  afterEach(() => {
    if (originalNodeEnv !== undefined) {
      process.env.NODE_ENV = originalNodeEnv
    }
  })

  it("文件头包含 @deprecated 注释与 M12+ 议题说明", () => {
    const source = readFileSync(adapterPath, "utf-8")
    expect(source).toMatch(/@deprecated/)
    // 必须指向 M12+ 或 M7+ 后续议题
    expect(source).toMatch(/M12\+|M7\+/)
  })

  it("production 模式：start() 立即抛错（与 GatewayClient.onGatewayEvent 一致）", async () => {
    process.env.NODE_ENV = "production"
    const { ExecutionEventAdapter } = await import("../execution-event-adapter")
    const gateway = new MockGatewayClient()
    const adapter = new ExecutionEventAdapter(gateway as any)

    expect(() => adapter.start()).toThrow(/生产模式|production|disabled/i)
  })

  it("development 模式：start() 不抛错（保留原行为）", async () => {
    process.env.NODE_ENV = "development"
    const { ExecutionEventAdapter } = await import("../execution-event-adapter")
    const gateway = new MockGatewayClient()
    const adapter = new ExecutionEventAdapter(gateway as any)

    expect(() => adapter.start()).not.toThrow()
  })

  it("test 模式：start() 不抛错", async () => {
    process.env.NODE_ENV = "test"
    const { ExecutionEventAdapter } = await import("../execution-event-adapter")
    const gateway = new MockGatewayClient()
    const adapter = new ExecutionEventAdapter(gateway as any)

    expect(() => adapter.start()).not.toThrow()
  })

  it("production 模式抛错信息包含 WebSocket 直连提示", async () => {
    process.env.NODE_ENV = "production"
    const { ExecutionEventAdapter } = await import("../execution-event-adapter")
    const gateway = new MockGatewayClient()
    const adapter = new ExecutionEventAdapter(gateway as any)

    try {
      adapter.start()
      expect.fail("应该抛错但未抛")
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      expect(message).toContain("WebSocket")
      expect(message).toContain("M7+")
    }
  })
})