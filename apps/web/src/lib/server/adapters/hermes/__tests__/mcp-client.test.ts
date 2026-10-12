/**
 * HermesMCPClient.callTool — A3 方案 A 审批门测试
 *
 * 验证 v3.45（方案 A）新增的 workspace 自动化等级门禁：
 * 1. 护栏拦截（workspace 等级 < L2）→ 不发送 tools/call、抛 GuardrailViolationError
 * 2. 护栏放行（workspace 等级 ≥ L2）→ 正常发送并解析 JSON-RPC 响应
 * 3. 审计/Receipt 写入失败不阻断执行（审计非致命原则）
 *
 * 用 fake child process（mock stdin/stdout）替代真实 Hermes 子进程，
 * 避免在本测试中 spawn 真实进程。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { ChildProcess, Readable } from "child_process"
import type { Writable } from "stream"
import { HermesMCPClient } from "../mcp-client"

// ==============================
// Mock 外部依赖（动态 import 目标）
// ==============================
vi.mock("@/lib/server/guardrail", () => ({
  validateTaskAutomationLevel: vi.fn(),
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("system"),
}))
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn().mockResolvedValue(undefined),
}))

import { validateTaskAutomationLevel } from "@/lib/server/guardrail"
import { writeAuditLog } from "@/lib/server/audit"
import { storeReceipt } from "@/lib/server/receipt-store"

const mockedValidate = vi.mocked(validateTaskAutomationLevel)
const mockedAudit = vi.mocked(writeAuditLog)
const mockedReceipt = vi.mocked(storeReceipt)

// ==============================
// fake child process
// ==============================
function makeFakeChild(): {
  child: ChildProcess
  stdoutHandlers: Array<(chunk: Buffer) => void>
  writeSpy: ReturnType<typeof vi.fn>
} {
  const stdoutHandlers: Array<(chunk: Buffer) => void> = []
  const writeSpy = vi.fn().mockReturnValue(true)
  const stdout = {
    on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
      if (event === "data") stdoutHandlers.push(cb)
    }),
  } as unknown as Readable

  const child = {
    on: vi.fn(),
    stdin: { write: writeSpy } as unknown as Writable,
    stdout,
    stderr: { on: vi.fn() },
  } as unknown as ChildProcess

  return { child, stdoutHandlers, writeSpy }
}

/** 推送一条 JSON-RPC 响应到 fake stdout（\n 分隔协议）。 */
function pushRpcResponse(stdoutHandlers: Array<(chunk: Buffer) => void>, id: number, result: unknown): void {
  const line = JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"
  for (const h of stdoutHandlers) h(Buffer.from(line, "utf-8"))
}

function guardrailError(msg = "安全护栏拦截：任务要求的自动化等级为 L2，已超出 Workspace 允许的最高等级 L1"): Error {
  const err = new Error(msg)
  err.name = "GuardrailViolationError"
  return err
}

describe("HermesMCPClient.callTool — A3 审批门", () => {
  beforeEach(() => {
    mockedValidate.mockReset()
    mockedAudit.mockClear()
    mockedReceipt.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe("护栏拦截（workspace 等级 < L2）", () => {
    it("不发送 tools/call、抛 GuardrailViolationError、写失败审计 + Receipt", async () => {
      mockedValidate.mockRejectedValue(guardrailError())
      const { child, writeSpy } = makeFakeChild()
      const client = new HermesMCPClient(child, {
        workspaceId: "ws-l1",
        taskId: "task-1",
        workflowRunId: "run-1",
        traceId: "trace-1",
      })

      await expect(client.callTool("messages_send", { content: "hi" })).rejects.toThrow(/安全护栏拦截/)

      // 关键断言：tools/call 请求未被发送（护栏前置拦截）
      expect(writeSpy).not.toHaveBeenCalled()
      // 失败审计 + ActionReceipt 已写
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "mcp.tool.called", riskLevel: "medium" })
      )
      expect(mockedReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "failure", connectorId: "mcp:messages_send" })
      )
    })

    it("护栏收到的 envelope 声明 L2/medium 且绑定调用上下文", async () => {
      mockedValidate.mockRejectedValue(guardrailError())
      const { child } = makeFakeChild()
      const client = new HermesMCPClient(child, {
        workspaceId: "ws-l1",
        taskId: "task-x",
        workflowRunId: "run-x",
        traceId: "trace-x",
      })

      await expect(client.callTool("messages_send", { content: "hi" })).rejects.toThrow()

      const envelope = mockedValidate.mock.calls[0][0] as Record<string, unknown>
      expect(envelope.workspaceId).toBe("ws-l1")
      expect(envelope.taskId).toBe("task-x")
      expect(envelope.workflowRunId).toBe("run-x")
      expect(envelope.actionType).toBe("mcp.call.messages_send")
      expect(envelope.automationLevel).toBe("L2")
      expect(envelope.riskLevel).toBe("medium")
      expect(mockedValidate.mock.calls[0][1]).toBe("system")
    })
  })

  describe("护栏放行（workspace 等级 ≥ L2）", () => {
    it("正常发送 tools/call 并解析 JSON-RPC 响应", async () => {
      mockedValidate.mockResolvedValue(undefined)
      const { child, stdoutHandlers, writeSpy } = makeFakeChild()
      const client = new HermesMCPClient(child, {
        workspaceId: "ws-l2",
        taskId: "task-2",
        workflowRunId: "run-2",
        traceId: "trace-2",
      })

      const promise = client.callTool("messages_send", { content: "hi" })
      // 等 callTool 推进到 request（护栏 mock 放行的微任务链）后再推送响应，
      // 避免响应先于 pending 注册被当作 orphan 丢弃
      await new Promise((r) => setTimeout(r, 0))
      // 首个请求 id=1（nextId 自增起点）
      pushRpcResponse(stdoutHandlers, 1, { message_id: "m1", conversation_id: "c1" })
      const result = await promise

      expect(result).toEqual({ message_id: "m1", conversation_id: "c1" })
      expect(writeSpy).toHaveBeenCalledTimes(1)
      // 成功审计 + Receipt
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "mcp.tool.called", riskLevel: "low" })
      )
      expect(mockedReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "success", connectorId: "mcp:messages_send" })
      )
    })
  })

  describe("审计非致命（审计/Receipt 失败不阻断执行）", () => {
    it("护栏放行 + 审计写入失败 → 工具仍正常返回", async () => {
      mockedValidate.mockResolvedValue(undefined)
      mockedAudit.mockRejectedValue(new Error("DB down"))
      mockedReceipt.mockRejectedValue(new Error("DB down"))

      const { child, stdoutHandlers } = makeFakeChild()
      const client = new HermesMCPClient(child, { workspaceId: "ws-l2" })

      const promise = client.callTool("messages_send", { content: "hi" })
      await new Promise((r) => setTimeout(r, 0))
      pushRpcResponse(stdoutHandlers, 1, { message_id: "m1" })
      const result = await promise
      expect(result).toEqual({ message_id: "m1" })
    })

    it("护栏拦截 + 审计写入失败 → 仍抛护栏错误", async () => {
      mockedValidate.mockRejectedValue(guardrailError())
      mockedAudit.mockRejectedValue(new Error("DB down"))
      mockedReceipt.mockRejectedValue(new Error("DB down"))

      const { child } = makeFakeChild()
      const client = new HermesMCPClient(child, { workspaceId: "ws-l1" })

      await expect(client.callTool("messages_send", { content: "hi" })).rejects.toThrow(/安全护栏拦截/)
    })
  })
})
