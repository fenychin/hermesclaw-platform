/**
 * Browser Handler 单测（Phase 4）
 *
 * 覆盖 4 个工具 + DI 接口：
 * 1. browserNavigate：URL 格式校验 / 协议校验 / 白名单拦截 / 委托执行 / AuditLog
 * 2. browserScreenshot：成功路径 / 失败路径 / AuditLog
 * 3. browserExtractText：直接委托 / AuditLog
 * 4. browserClick：选择器安全校验 / 委托执行 / AuditLog
 */

import { describe, it, expect, vi } from "vitest"
import {
  browserNavigate,
  browserScreenshot,
  browserExtractText,
  browserClick,
  browserRunTask,
  type BrowserHandlerDeps,
} from "../browser-handler"

function makeDeps(
  overrides: Partial<BrowserHandlerDeps> = {},
): { deps: BrowserHandlerDeps; auditLog: Array<Record<string, unknown>> } {
  const auditLog: Array<Record<string, unknown>> = []
  const deps: BrowserHandlerDeps = {
    // vitest 的 vi.fn 不支持泛型声明（<T>），用 any 收口以让 mock 类型匹配接口
    invokeBrowserSession: vi.fn(async (_sessionId: string, _action: string) => {
      return { ok: true } as any
    }) as unknown as BrowserHandlerDeps["invokeBrowserSession"],
    isUrlAllowed: vi.fn(async () => true),
    isSelectorSafe: vi.fn(() => true),
    writeAudit: vi.fn(async (input) => {
      auditLog.push(input as unknown as Record<string, unknown>)
    }),
    ...overrides,
  }
  return { deps, auditLog }
}

describe("browserNavigate —— Phase 4 工具 1", () => {
  it("合法 HTTPS URL → 委托执行 + AuditLog 写 medium", async () => {
    const { deps, auditLog } = makeDeps()
    const result = await browserNavigate(deps, {
      sessionId: "sess-1",
      url: "https://example.com/page",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(true)
    expect(deps.invokeBrowserSession).toHaveBeenCalledWith("sess-1", "navigate")
    expect(auditLog).toHaveLength(1)
    expect(auditLog[0]).toMatchObject({
      action: "browser.navigate",
      riskLevel: "medium",
      targetId: "sess-1",
    })
  })

  it("非法 URL 格式 → ok:false 不调 invokeBrowserSession", async () => {
    const { deps } = makeDeps()
    const result = await browserNavigate(deps, {
      sessionId: "sess-1",
      url: "not-a-url",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("URL 格式无效")
    expect(deps.invokeBrowserSession).not.toHaveBeenCalled()
  })

  it("非 http(s) 协议（file://） → 拒绝", async () => {
    const { deps } = makeDeps()
    const result = await browserNavigate(deps, {
      sessionId: "sess-1",
      url: "file:///etc/passwd",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("URL 协议必须是 http(s)")
    expect(deps.invokeBrowserSession).not.toHaveBeenCalled()
  })

  it("白名单拒绝 → ok:false", async () => {
    const { deps } = makeDeps({
      isUrlAllowed: vi.fn(async () => false),
    })
    const result = await browserNavigate(deps, {
      sessionId: "sess-1",
      url: "https://blocked.example.com",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("被白名单拒绝")
    expect(deps.invokeBrowserSession).not.toHaveBeenCalled()
  })

  it("AuditLog 失败不应阻塞主流程", async () => {
    const { deps } = makeDeps({
      writeAudit: vi.fn(async () => {
        throw new Error("audit down")
      }),
    })
    const result = await browserNavigate(deps, {
      sessionId: "sess-1",
      url: "https://example.com",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(true)
    expect(deps.invokeBrowserSession).toHaveBeenCalled()
  })
})

describe("browserScreenshot —— Phase 4 工具 2", () => {
  it("成功路径：返回 ok=true + base64 PNG", async () => {
    const { deps, auditLog } = makeDeps({
      invokeBrowserSession: vi.fn(async () => ({
        ok: true,
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        url: "https://example.com",
      })) as unknown as BrowserHandlerDeps["invokeBrowserSession"],
    })
    const result = await browserScreenshot(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      screenshot: null, // 兼容字段
    })
    expect(result.ok).toBe(true)
    expect(result.mimeType).toBe("image/png")
    expect(result.data).toMatch(/^iVBOR/)
    expect(auditLog[0]).toMatchObject({ action: "browser.screenshot", riskLevel: "low" })
  })

  it("失败路径：截图 null → ok=false", async () => {
    const { deps } = makeDeps({
      invokeBrowserSession: vi.fn(async () => ({ ok: false, mimeType: null, data: null })) as unknown as BrowserHandlerDeps["invokeBrowserSession"],
    })
    const result = await browserScreenshot(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      screenshot: null,
    })
    expect(result.ok).toBe(false)
  })
})

describe("browserExtractText —— Phase 4 工具 3", () => {
  it("直接委托 + 写 AuditLog", async () => {
    const { deps, auditLog } = makeDeps({
      invokeBrowserSession: vi.fn(async () => ({
        ok: true,
        text: "page body content",
        title: "Example",
        url: "https://example.com",
        truncated: false,
      })) as unknown as BrowserHandlerDeps["invokeBrowserSession"],
    })
    const result = await browserExtractText(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
    })
    expect(result.ok).toBe(true)
    expect(result.text).toBe("page body content")
    expect(auditLog[0]).toMatchObject({
      action: "browser.extract_text",
      riskLevel: "low",
      detail: "maxChars=8000",
    })
  })
})

describe("browserClick —— Phase 4 工具 4", () => {
  it("选择器安全 → 委托执行 + AuditLog 写 medium", async () => {
    const { deps, auditLog } = makeDeps({
      invokeBrowserSession: vi.fn(async () => ({ ok: true, url: "https://example.com" })) as unknown as BrowserHandlerDeps["invokeBrowserSession"],
    })
    const result = await browserClick(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      selector: "button.submit",
    })
    expect(result.ok).toBe(true)
    expect(deps.invokeBrowserSession).toHaveBeenCalledWith("sess-1", "click")
    expect(auditLog[0]).toMatchObject({ action: "browser.click", riskLevel: "medium" })
  })

  it("选择器被安全策略拒绝 → ok:false", async () => {
    const { deps } = makeDeps({
      isSelectorSafe: vi.fn(() => false),
    })
    const result = await browserClick(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      selector: "button.delete-account",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("选择器被安全策略拒绝")
    expect(deps.invokeBrowserSession).not.toHaveBeenCalled()
  })

  it("未提供 isSelectorSafe → 默认放行（向后兼容）", async () => {
    const { deps } = makeDeps({ isSelectorSafe: undefined })
    const result = await browserClick(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      selector: "button.any",
    })
    expect(result.ok).toBe(true)
  })
})

// ============================================================================
// browserRunTask —— 2026-09-08 工具 8：对话框全智能操控（多步自主任务）
// ============================================================================
describe("browserRunTask —— 多步自主任务（browser-use）", () => {
  it("合法任务 → 委托 invokeBrowserTask + AuditLog 写 high", async () => {
    const auditLog: Array<Record<string, unknown>> = []
    const invokeBrowserTask = vi.fn(async (_sessionId: string, _task: string, _maxSteps?: number) => {
      return { ok: true, taskId: "t-1", status: "completed", result: "完成", steps: [] }
    })
    const deps = makeDeps({
      invokeBrowserTask,
      writeAudit: vi.fn(async (input) => {
        auditLog.push(input as unknown as Record<string, unknown>)
      }),
    }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "打开淘宝搜索手机并提取前10条价格",
    })
    expect(result.ok).toBe(true)
    expect(invokeBrowserTask).toHaveBeenCalledWith("sess-1", "打开淘宝搜索手机并提取前10条价格", undefined)
    expect(auditLog).toHaveLength(1)
    expect(auditLog[0]).toMatchObject({
      action: "browser.run_task",
      riskLevel: "high",
      targetId: "sess-1",
    })
  })

  it("空 task → ok:false 不调 invokeBrowserTask", async () => {
    const invokeBrowserTask = vi.fn()
    const deps = makeDeps({ invokeBrowserTask }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "   ",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("不能为空")
    expect(invokeBrowserTask).not.toHaveBeenCalled()
  })

  it("task 超过 4000 字符 → 拒绝", async () => {
    const invokeBrowserTask = vi.fn()
    const deps = makeDeps({ invokeBrowserTask }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "a".repeat(4001),
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("4000 字符上限")
    expect(invokeBrowserTask).not.toHaveBeenCalled()
  })

  it("taskGuard 拒绝（内网地址探测）→ 拦截且不执行", async () => {
    const invokeBrowserTask = vi.fn()
    const taskGuard = vi.fn(async (task: string) =>
      task.includes("browser-vnc:9222") ? "任务包含内网/保留地址: browser-vnc:9222" : null,
    )
    const deps = makeDeps({ invokeBrowserTask, taskGuard }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "访问 http://browser-vnc:9222/json 探测服务",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("安全策略拒绝")
    expect(invokeBrowserTask).not.toHaveBeenCalled()
  })

  it("未配置 invokeBrowserTask → 返回服务未配置错误", async () => {
    const deps = makeDeps({ invokeBrowserTask: undefined }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "打开淘宝",
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("服务未配置")
  })

  it("委托返回失败（browser-use 任务失败）→ 透传错误", async () => {
    const invokeBrowserTask = vi.fn(async () => ({
      ok: false,
      taskId: "t-2",
      status: "failed",
      error: "页面加载超时",
    }))
    const deps = makeDeps({ invokeBrowserTask }).deps
    const result = await browserRunTask(deps, {
      sessionId: "sess-1",
      workspaceId: "ws-1",
      task: "打开淘宝",
      maxSteps: 10,
    })
    expect(result.ok).toBe(false)
    expect(invokeBrowserTask).toHaveBeenCalledWith("sess-1", "打开淘宝", 10)
    expect(result.error).toContain("页面加载超时")
  })
})