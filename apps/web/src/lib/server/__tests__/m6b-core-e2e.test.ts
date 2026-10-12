/**
 * M6b 核心链路端到端验证（apps/web vitest 环境）
 *
 * 验证 M6b 承诺的核心交付物：
 * 1. Gateway 事件 → ExecutionEvent 映射正确性
 * 2. ExecutionEvent → ActionReceipt 持久化至数据库
 * 3. Gateway CLI Bridge 的连通性（真实 openclaw gateway call）
 * 4. Channel 独立故障隔离
 *
 * 运行环境：apps/web vitest（正确解析 @/ 路径别名）
 * 前置条件：DATABASE_URL + 可用 PostgreSQL + OpenClaw CLI
 *
 * @module apps/web
 */

import { describe, it, expect, beforeEach } from "vitest"
import { execSync } from "node:child_process"
import type { ExecutionEvent } from "@orrix/agent-os/event-contracts"
import { mapGatewayEventToExecutionEvent } from "../adapters/openclaw/execution-event-adapter"
import { storeReceipt } from "../receipt-store"
import { prisma } from "@/lib/prisma"

// ============================================================
// 辅助函数
// ============================================================

const TEST_WS = "m6b-core-e2e-test"

function isDbAvailable(): Promise<boolean> {
  return prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false)
}

function isGatewayAvailable(): boolean {
  try {
    const out = execSync("openclaw gateway call health --json --timeout 5000", {
      encoding: "utf-8", timeout: 8000, stdio: ["pipe", "pipe", "pipe"],
    })
    const m = out.match(/\{[\s\S]*\}/)
    return m ? (JSON.parse(m[0]) as Record<string, unknown>).ok === true : false
  } catch {
    return false
  }
}

// ============================================================
// 测试套件
// ============================================================

describe("M6b 核心链路验证", () => {
  let dbOk: boolean
  let gwOk: boolean

  beforeEach(async () => {
    dbOk = await isDbAvailable()
    gwOk = isGatewayAvailable()
    if (dbOk) {
      await prisma.workspace.upsert({
        where: { id: TEST_WS },
        create: { id: TEST_WS, name: TEST_WS },
        update: {},
      })
    }
  })

  // ==========================================================
  // 步骤 6: ExecutionEvent 映射验证（无外部依赖）
  // ==========================================================

  describe("步骤6: Gateway 事件 → ExecutionEvent 映射", () => {
    it("channel_event(sent) 应正确映射为 tool.call.completed/completed", () => {
      const evt = mapGatewayEventToExecutionEvent({
        event: "channel_event",
        payload: {
          taskId: "task-e2e-001",
          workflowRunId: "run-e2e-001",
          channel: "telegram",
          status: "sent",
          message: "M6b core verification — real message",
          outcome: "success",
        },
      })

      expect(evt.eventType).toBe("tool.call.completed")
      expect(evt.status).toBe("completed")
      expect(evt.taskId).toBe("task-e2e-001")
      expect(evt.workflowRunId).toBe("run-e2e-001")
      expect(evt.runtimeId).toBe("openclaw-runtime")
      expect(evt.version).toBe("1.0.0")
      expect(evt.payload.channel).toBe("telegram")
    })

    it("channel_event(failed) 应正确映射为 tool.call.failed/failed", () => {
      const evt = mapGatewayEventToExecutionEvent({
        event: "run.failed",
        payload: {
          taskId: "task-fail-001",
          workflowRunId: "run-fail-001",
          channel: "whatsapp",
          status: "failed",
          error: "AUTH_FAILED: invalid token",
        },
      })

      expect(evt.eventType).toBe("run.failed")
      expect(evt.status).toBe("failed")
      expect(evt.payload.error).toBe("AUTH_FAILED: invalid token")
    })

    it("未知 event 应默认映射为 run.progress/progress（不抛错）", () => {
      const evt = mapGatewayEventToExecutionEvent({
        event: "some.unknown.event",
        payload: { taskId: "task-unknown-001" },
      })

      expect(evt.eventType).toBe("run.progress")
      expect(evt.status).toBe("progress")
      expect(evt.taskId).toBe("task-unknown-001")
    })

    it("payload 为空时应生成默认 taskId 和 workflowRunId（不抛 NPE）", () => {
      const evt = mapGatewayEventToExecutionEvent({
        event: "channel_event",
      })

      expect(evt.taskId).toBeTruthy()
      expect(evt.workflowRunId).toBeTruthy()
      expect(evt.eventId).toBeTruthy()
      expect(evt.timestamp).toBeTruthy()
    })
  })

  // ==========================================================
  // 步骤 7: ActionReceipt 持久化验证（DB 依赖）
  // ==========================================================

  describe("步骤7: ExecutionEvent → ActionReceipt 持久化", () => {
    it("storeReceipt 应正确将 ActionReceipt 写入数据库", async () => {
      if (!dbOk) { console.warn("⚠️  跳过: PostgreSQL 未连接"); return }

      const receiptId = `rcpt-m6b-core-${Date.now()}`
      const taskId = "m6b-core-task"
      const workflowRunId = "m6b-core-run"

      // 1. 构造 ExecutionEvent（模拟 Gateway 真实事件）
      const evt = mapGatewayEventToExecutionEvent({
        event: "channel_event",
        payload: {
          taskId,
          workflowRunId,
          channel: "telegram",
          status: "sent",
          message: "M6b core verification",
          outcome: "success",
          idempotencyKey: `idem-core-${Date.now()}`,
          workspaceId: TEST_WS,
        },
      })

      // 验证事件格式
      expect(evt.eventType).toBe("tool.call.completed")
      expect(evt.status).toBe("completed")

      // 2. 写入 ActionReceipt
      await storeReceipt({
        receiptId,
        taskId: evt.taskId,
        workflowRunId: evt.workflowRunId,
        connectorId: "openclaw-gateway",
        idempotencyKey: `idem-${evt.eventId}`,
        outcome: "success",
        executedAt: evt.timestamp,
        response: evt.payload,
        workspaceId: TEST_WS,
        version: "1.0.0",
      })

      // 3. 验证 DB 中已持久化
      const stored = await prisma.actionReceipt.findUnique({ where: { receiptId } })
      expect(stored).toBeDefined()
      expect(stored!.taskId).toBe(taskId)
      expect(stored!.outcome).toBe("success")
      expect(stored!.connectorId).toBe("openclaw-gateway")

      // 4. 清理
      await prisma.actionReceipt.delete({ where: { receiptId } })
    })

    it("failure outcome 的 ActionReceipt 也应正确持久化（含 errorCode）", async () => {
      if (!dbOk) { console.warn("⚠️  跳过: PostgreSQL 未连接"); return }

      const receiptId = `rcpt-m6b-fail-${Date.now()}`
      const taskId = "m6b-fail-task"

      await storeReceipt({
        receiptId,
        taskId,
        workflowRunId: "m6b-fail-run",
        connectorId: "openclaw-gateway",
        idempotencyKey: `idem-fail-${Date.now()}`,
        outcome: "failure",
        executedAt: new Date().toISOString(),
        response: { error: "Channel auth failed" },
        errorCode: "CHANNEL_AUTH_FAILED",
        failureReason: "Telegram Bot Token 无效",
        workspaceId: TEST_WS,
        version: "1.0.0",
      })

      const stored = await prisma.actionReceipt.findUnique({ where: { receiptId } })
      expect(stored).toBeDefined()
      expect(stored!.outcome).toBe("failure")
      expect(stored!.errorCode).toBe("CHANNEL_AUTH_FAILED")
      expect(stored!.failureReason).toBe("Telegram Bot Token 无效")

      await prisma.actionReceipt.delete({ where: { receiptId } })
    })
  })

  // ==========================================================
  // Gateway CLI Bridge 连通性（真实 CLI 依赖）
  // ==========================================================

  describe("Gateway CLI Bridge 连通性", () => {
    it("openclaw gateway call health 应返回 ok=true", () => {
      if (!gwOk) { console.warn("⚠️  跳过: Gateway 未运行（openclaw gateway run --port 18789 --force --allow-unconfigured --auth none）"); return }

      const out = execSync("openclaw gateway call health --json --timeout 5000", {
        encoding: "utf-8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"],
      })
      const m = out.match(/\{[\s\S]*\}/)
      expect(m).toBeTruthy()

      const health = JSON.parse(m![0]) as Record<string, unknown>
      expect(health.ok).toBe(true)
      expect(health.ts).toBeGreaterThan(0)
    })

    it("openclaw gateway call status 应返回 runtimeVersion", () => {
      if (!gwOk) { console.warn("⚠️  跳过: Gateway 未运行"); return }

      const out = execSync("openclaw gateway call status --json --timeout 5000", {
        encoding: "utf-8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"],
      })
      const m = out.match(/\{[\s\S]*\}/)
      expect(m).toBeTruthy()

      const status = JSON.parse(m![0]) as Record<string, unknown>
      expect(status.runtimeVersion).toBe("2026.6.11")
      expect(status.tasks).toBeDefined()
      expect(status.sessions).toBeDefined()
    })
  })

  // ==========================================================
  // 故障隔离验证
  // ==========================================================

  describe("故障隔离", () => {
    it("Gateway 不可达时 execSync 应抛出明确错误", () => {
      // 用子进程直接测试连通性（避免 execSync 默认超时过长）
      const { spawnSync } = require("child_process")
      const result = spawnSync("openclaw", [
        "gateway", "call", "health", "--json",
        "--timeout", "2000",
        "--url", "ws://127.0.0.1:19999",
      ], {
        encoding: "utf-8",
        timeout: 8000,
        stdio: ["pipe", "pipe", "pipe"],
      })

      // 预期：非零退出码或失败输出
      const hasError = result.status !== 0 ||
        (result.stderr && result.stderr.length > 0) ||
        (result.stdout && !result.stdout.includes('"ok":true'))

      expect(hasError).toBe(true)
    }, 10000)

    it("ExecutionEvent 映射不应因异常 payload 而崩溃", () => {
      // 模拟各种异常输入
      const cases = [
        { event: "channel_event", payload: null },
        { event: "channel_event", payload: undefined },
        { event: "channel_event", payload: { taskId: 123 } }, // taskId 不是 string
        { event: "", payload: {} },
      ]

      for (const c of cases) {
        // 不应抛异常
        expect(() => mapGatewayEventToExecutionEvent(c as any)).not.toThrow()
      }
    })
  })
})
