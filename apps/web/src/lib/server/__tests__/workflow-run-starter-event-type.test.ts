/**
 * workflow-run-starter.ts eventType 合法化回归测试
 *
 * 验证目标：
 * 1. resumeWorkflowRun 不再使用非法 eventType "approval.verified"
 * 2. 改用合法的 "approval.resolved"（EventTypeSchema enum 内）
 * 3. EventTypeSchema 应拒绝 "approval.verified"（既验证修复）
 * 4. EventTypeSchema 应接受 "approval.resolved"（既验证修复）
 *
 * 上下文：
 * - approval.verified 在 audit-action.ts（AuditAction 域）合法
 * - 但在 EventTypeSchema（ExecutionEvent 域）非法
 * - tsc-full.txt:96-99 中此非法 eventType 是同类错误源
 */

// @vitest-environment node
import { describe, it, expect, vi } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"

describe("workflow-run-starter.ts eventType 合法化（M11.2 #4.4 修复回归）", () => {
  const filePath = resolve(
    __dirname,
    "../workflow-run-starter.ts",
  )

  it("不再使用非法 eventType 'approval.verified'", () => {
    const source = readFileSync(filePath, "utf-8")
    // executionEvent.create 块内不得再出现 eventType: "approval.verified"
    // 但 audit-action 中的 APPROVAL_VERIFIED 常量是另一回事（合法）
    const matches = source.match(/eventType:\s*["']approval\.verified["']/g) ?? []
    expect(matches).toHaveLength(0)
  })

  it("改用合法 eventType 'approval.resolved'", () => {
    const source = readFileSync(filePath, "utf-8")
    expect(source).toMatch(/eventType:\s*["']approval\.resolved["']/)
  })

  it("EventTypeSchema 拒绝 'approval.verified'（回归保证）", async () => {
    const { EventTypeSchema } = await import("@orrix/agent-os/event-contracts")
    const result = EventTypeSchema.safeParse("approval.verified")
    expect(result.success).toBe(false)
  })

  it("EventTypeSchema 接受 'approval.resolved'（保证修复使用合法值）", async () => {
    const { EventTypeSchema } = await import("@orrix/agent-os/event-contracts")
    const result = EventTypeSchema.safeParse("approval.resolved")
    expect(result.success).toBe(true)
  })

  it("executionEvent.create 块附近不再使用非法 status 'running'", () => {
    const source = readFileSync(filePath, "utf-8")
    // 找出 executionEvent.create 块附近 ±500 字符的 status: 'running'
    // 排除 idempotencyMap 等类型定义的合法 'running' 字面量
    const createBlockMatch = source.match(
      /prisma\.executionEvent\.create\([\s\S]{0,500}?\}\)/,
    )
    expect(createBlockMatch).not.toBeNull()
    if (createBlockMatch) {
      expect(createBlockMatch[0]).not.toMatch(/status:\s*["']running["']/)
    }
  })

  it("executionEvent.create 块使用合法 ExecutionStatus", () => {
    const source = readFileSync(filePath, "utf-8")
    // 找出 executionEvent.create 块附近的 status
    const evtMatch = source.match(
      /eventType:\s*["']approval\.resolved["'][\s\S]{0,300}?status:\s*["']([^"']+)["']/,
    )
    expect(evtMatch).not.toBeNull()
    const legalStatuses = ["started", "progress", "completed", "failed", "cancelled"]
    if (evtMatch) {
      expect(legalStatuses).toContain(evtMatch[1])
    }
  })

  it("executionEvent.create 使用强类型 prisma.executionEvent.create（非 (prisma as any) 防御链）", () => {
    const source = readFileSync(filePath, "utf-8")
    // P0-009 修复后必须使用强类型调用
    expect(source).toMatch(/prisma\.executionEvent\.create\(/)
    expect(source).not.toMatch(/\(prisma as any\)\.executionEvent/)
  })
})