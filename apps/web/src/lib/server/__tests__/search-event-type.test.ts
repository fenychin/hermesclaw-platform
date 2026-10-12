/**
 * search 模块 eventType 合法化回归测试
 *
 * 验证目标：
 * 1. captcha-handoff-impl.ts 不再使用 "tool.call.progress"
 * 2. 改用合法 "run.progress"
 * 3. execute-search-task.ts 在 emitEvent 边界把 "tool.call.progress" 映射为 "run.progress"
 * 4. 映射后的 eventType 全部能被 EventTypeSchema 接受
 *
 * 上下文：
 * - BrowserRuntime 内部 BrowserRuntimeEvent 类型允许 "tool.call.progress"，
 *   但 ExecutionEventSchema.EventTypeSchema 不接受。
 * - tsc-full.txt:96 / 98-99 是这两处错误的报告位置。
 */

// @vitest-environment node
import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { WEB_ROOT } from "@/test/app-root"

describe("search 模块 eventType 合法化（M11.2 #4.5 修复回归）", () => {
  const captchaPath = resolve(
    WEB_ROOT,
    "src/lib/server/search/captcha-handoff-impl.ts",
  )
  const executeSearchPath = resolve(
    WEB_ROOT,
    "src/lib/server/search/execute-search-task.ts",
  )

  it("captcha-handoff-impl.ts 不再使用非法 eventType 'tool.call.progress'", () => {
    const source = readFileSync(captchaPath, "utf-8")
    const matches = source.match(/eventType:\s*["']tool\.call\.progress["']/g) ?? []
    expect(matches).toHaveLength(0)
  })

  it("captcha-handoff-impl.ts 改用合法 eventType 'run.progress'", () => {
    const source = readFileSync(captchaPath, "utf-8")
    expect(source).toMatch(/eventType:\s*["']run\.progress["']/)
  })

  it("execute-search-task.ts 在 emitEvent 边界做 'tool.call.progress' → 'run.progress' 映射", () => {
    const source = readFileSync(executeSearchPath, "utf-8")
    // 源码必须包含映射三元表达式
    expect(source).toMatch(/tool\.call\.progress/)
    expect(source).toMatch(/run\.progress/)
    // 必须有 ? : 形态的条件映射
    expect(source).toMatch(/["']tool\.call\.progress["']\s*\?\s*["']run\.progress["']/)
  })

  it("映射后所有 eventType 全部合法（EventTypeSchema 全集验证）", async () => {
    const { EventTypeSchema } = await import("@orrix/agent-os/event-contracts")

    // 1. 直接引用：run.progress
    expect(EventTypeSchema.safeParse("run.progress").success).toBe(true)

    // 2. 映射分支：tool.call.progress → run.progress
    const raw = "tool.call.progress"
    const mapped = raw === "tool.call.progress" ? "run.progress" : raw
    expect(EventTypeSchema.safeParse(mapped).success).toBe(true)

    // 3. 边界检查：原始 tool.call.progress 仍非法（这是 BrowserRuntime 内部使用的，边界映射负责）
    expect(EventTypeSchema.safeParse("tool.call.progress").success).toBe(false)
  })

  it("execute-search-task.ts import 了 ExecutionEvent 类型（用于映射后类型断言）", () => {
    const source = readFileSync(executeSearchPath, "utf-8")
    // Phase 5 伞包收敛：匹配旧 @hermesclaw/event-contracts 与新 @orrix/agent-os/event-contracts
    const pkg = "(?:@hermesclaw\\/event-contracts|@orrix\\/agent-os\\/event-contracts)"
    expect(source).toMatch(
      new RegExp(`import\\s+type\\s*\\{[^}]*\\bExecutionEvent\\b[^}]*\\}\\s+from\\s+["']${pkg}["']`),
    )
  })

  it("execute-search-task.ts 保留 emitEvent 边界回调接入 BrowserRuntime", () => {
    const source = readFileSync(executeSearchPath, "utf-8")
    expect(source).toMatch(/emitEvent:\s*\(event\)\s*=>/)
  })
})