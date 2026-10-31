/**
 * ExecutionEvent 通道路由回归测试（M11.2 / Capability #4 修复）
 *
 * 验证目标：
 * 1. evolution/adopt/route.ts 中的提案采纳流程改走 emitEvent（localSsePublisher）
 *    而不是 emitBusEvent（Node EventEmitter 总线）
 *
 * 验证策略：
 * - 静态分析：从源码字符串中确认 emitBusEvent 不再被该模块 import / 调用
 * - 动态验证：通过 registerEventPublisher 注入捕获器，确认事件能进入
 *   localSsePublisher 通道（即被 SSE 客户端可见）
 *
 * 与 execution-bus 总线的关系：
 * - subscribeExecutionEvents / emitBusEvent 仍保留，execution-bus 总线自身不受影响
 *
 * 历史说明：原 industry-intel-service.ts 的 sandbox.submit 通道断言随 B3.3
 * 行业情报服务迁出底座（industry-intelligence 包）而下线，本文件只保留仍在底座的
 * evolution/adopt 与 execution-bus 向后兼容覆盖。
 */

// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { WEB_ROOT } from "@/test/app-root"

// Phase 5 伞包收敛：旧 @hermesclaw/openclaw-adapter 已并入 @orrix/agent-os/adapter
const ADAPTER_PKG = "(?:@hermesclaw\\/openclaw-adapter|@orrix\\/agent-os\\/adapter)"

describe("ExecutionEvent 通道路由（M11.2 #4.1 修复回归）", () => {
  const evolutionAdoptRoutePath = resolve(
    WEB_ROOT,
    "src/app/api/v1/evolution/adopt/route.ts",
  )

  let originalNodeEnv: string | undefined

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "development"
  })

  afterEach(() => {
    if (originalNodeEnv !== undefined) {
      process.env.NODE_ENV = originalNodeEnv
    }
  })

  describe("evolution/adopt/route.ts", () => {
    it("不再 import emitBusEvent", () => {
      const source = readFileSync(evolutionAdoptRoutePath, "utf-8")
      expect(source).not.toMatch(new RegExp(`import\\s*\\{[^}]*\\bemitBusEvent\\b[^}]*\\}\\s*from\\s*["']${ADAPTER_PKG}["']`))
    })

    it("import 了 emitEvent", () => {
      const source = readFileSync(evolutionAdoptRoutePath, "utf-8")
      expect(source).toMatch(new RegExp(`import\\s*\\{[^}]*\\bemitEvent\\b[^}]*\\}\\s*from\\s*["']${ADAPTER_PKG}["']`))
    })

    it("内部 proposal.adopted 流程改用 emitEvent", () => {
      const source = readFileSync(evolutionAdoptRoutePath, "utf-8")
      // proposal.adopted 流程 emit 两次（started + completed），所以至少出现 2 次
      const emitEventMatches = source.match(/\bemitEvent\s*\(/g) ?? []
      expect(emitEventMatches.length).toBeGreaterThanOrEqual(2)
      expect(source).not.toContain("emitBusEvent")
    })
  })

  describe("emitEvent 通道动态验证（localSsePublisher 捕获）", () => {
    it("evolution/adopt 通过 emitEvent 推送的事件能被 SSE 通道捕获", async () => {
      const {
        registerEventPublisher,
        emitEvent,
        createExecutionEvent,
      } = await import("@orrix/agent-os/adapter")
      type ExecEvt = Parameters<typeof createExecutionEvent>[0] & {
        eventId: string
        timestamp: string
        version: string
      }

      const captured: ExecEvt[] = []
      registerEventPublisher((evt) => {
        captured.push(evt as ExecEvt)
      })

      // 模拟 evolution/adopt 中 proposal.adopted 的事件链
      emitEvent(
        createExecutionEvent({
          taskId: "task-prop-001",
          workflowRunId: "run-prop-001",
          runtimeId: "hermes-proposal-engine",
          eventType: "run.started",
          status: "started",
          payload: { action: "evolution.proposal.adopted" },
        }) as ExecEvt,
      )
      emitEvent(
        createExecutionEvent({
          taskId: "task-prop-001",
          workflowRunId: "run-prop-001",
          runtimeId: "hermes-proposal-engine",
          eventType: "run.completed",
          status: "completed",
          payload: { action: "evolution.proposal.adopted", proposalStatus: "pending" },
        }) as ExecEvt,
      )

      expect(captured).toHaveLength(2)
      expect(captured.map((e) => e.eventType)).toEqual([
        "run.started",
        "run.completed",
      ])
    })

    it("execution-bus 总线自身仍工作（向后兼容：e2e 测试在用）", async () => {
      // 验证 emitBusEvent 仍能正常广播到 subscribeExecutionEvents 的订阅者
      const { emitBusEvent, subscribeExecutionEvents } = await import(
        "@orrix/agent-os/adapter"
      )
      type ExecEvt = Parameters<typeof emitBusEvent>[0]

      const taskId = `task-bus-${Date.now()}`
      const received: ExecEvt[] = []
      const unsubscribe = subscribeExecutionEvents(taskId, (evt) => {
        received.push(evt)
      })

      try {
        emitBusEvent({
          eventId: `evt-bus-${Date.now()}`,
          taskId,
          workflowRunId: "run-bus-001",
          runtimeId: "openclaw-runtime",
          eventType: "run.started",
          status: "started",
          timestamp: new Date().toISOString(),
          payload: { message: "bus 仍工作" },
          version: "1.0.0",
        })

        expect(received).toHaveLength(1)
        expect(received[0].taskId).toBe(taskId)
      } finally {
        unsubscribe()
      }
    })
  })
})
