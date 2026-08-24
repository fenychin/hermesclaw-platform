/**
 * /api/execution-events/[taskId] 孤儿路由 410 Gone 回归测试
 *
 * 验证目标：
 * 1. GET 请求必须返回 HTTP 410 Gone
 * 2. 响应体必须包含迁移目标 WebSocket 端点说明（CLAUDE.md §14.4 错误信息规范）
 * 3. Content-Type 必须为 JSON
 * 4. 文件头必须包含 @deprecated JSDoc 注释
 *
 * 上下文：
 * - 此路由已被废弃，实际消费方已迁移至 /ws/tasks/[taskId]/events WebSocket
 * - 详见 apps/web/src/hooks/useExecutionEvents.ts:14
 * - 保留路由文件以避免生产构建期引用风险
 */

// @vitest-environment node
import { describe, it, expect } from "vitest"
import { readFileSync, existsSync } from "fs"
import { resolve } from "path"
import { WEB_ROOT } from "@/test/app-root"
import { GET } from "../../../app/api/execution-events/[taskId]/route"

const ROUTE_PATH = resolve(
  WEB_ROOT,
  "src/app/api/execution-events/[taskId]/route.ts",
)

describe("/api/execution-events/[taskId] 孤儿路由（M11.2 #4.2 修复回归）", () => {
  it("路由文件保留（删除会导致生产构建期引用风险）", () => {
    expect(existsSync(ROUTE_PATH)).toBe(true)
  })

  it("路由文件头包含 @deprecated JSDoc 注释", () => {
    const source = readFileSync(ROUTE_PATH, "utf-8")
    expect(source).toMatch(/@deprecated/)
  })

  it("GET 请求返回 HTTP 410 Gone", async () => {
    const request = new Request(
      "http://localhost/api/execution-events/task-test-001",
    ) as unknown as Parameters<typeof GET>[0]
    const ctx = {
      params: Promise.resolve({ taskId: "task-test-001" }),
    } as unknown as Parameters<typeof GET>[1]

    const response = await GET(request, ctx)

    expect(response.status).toBe(410)
  })

  it("GET 响应 Content-Type 为 application/json", async () => {
    const request = new Request(
      "http://localhost/api/execution-events/task-test-002",
    ) as unknown as Parameters<typeof GET>[0]
    const ctx = {
      params: Promise.resolve({ taskId: "task-test-002" }),
    } as unknown as Parameters<typeof GET>[1]

    const response = await GET(request, ctx)
    const contentType = response.headers.get("Content-Type") ?? ""
    expect(contentType).toMatch(/application\/json/)
  })

  it("GET 响应体包含迁移目标 WebSocket 端点说明", async () => {
    const request = new Request(
      "http://localhost/api/execution-events/task-test-003",
    ) as unknown as Parameters<typeof GET>[0]
    const ctx = {
      params: Promise.resolve({ taskId: "task-test-003" }),
    } as unknown as Parameters<typeof GET>[1]

    const response = await GET(request, ctx)
    const body = (await response.json()) as Record<string, unknown>

    // CLAUDE.md §14.4 三段结构：发生了什么 / 为什么 / 下一步可以做什么
    expect(body.message).toContain("已迁移")
    expect(body.reason).toBeTruthy()
    expect(body.nextStep).toContain("WebSocket")
    expect(String(body.nextStep)).toMatch(/\/ws\/tasks\//)
    expect(body.deprecatedSince).toBe("M11.2")
  })

  it("GET 响应体不抛 500（即使 taskId 缺失）", async () => {
    // 验证错误处理：即使没有 taskId 也不会 throw，而是返回 410
    const request = new Request(
      "http://localhost/api/execution-events/",
    ) as unknown as Parameters<typeof GET>[0]
    const ctx = {
      params: Promise.resolve({ taskId: "" }),
    } as unknown as Parameters<typeof GET>[1]

    const response = await GET(request, ctx)
    expect(response.status).toBe(410)
    expect(response.status).not.toBe(500)
  })
})