/**
 * Phase UX-3 源码契约测试：Trace 持久化与 Projection 404 降级。
 *
 * 目标：防止以下修复被意外回退。
 * - chat/route.ts 流式结束后调用 finalizeTrace + saveReasoningTrace。
 * - chat/route.ts 提前创建 reasoningTrace 并复用同一 traceId。
 * - reasoning-trace.ts 提供 saveReasoningTrace 与 getReasoningTrace。
 * - use-conversation-projection.ts 提供 ProjectionNotFoundError。
 */
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(__dirname, "../../../..")

function readSrc(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf-8")
}

describe("UX-3: chat trace 持久化契约", () => {
  // P2-1 修复：业务逻辑从 route.ts 下沉到 chat-route-service.ts
  const src = readSrc("src/lib/server/chat/chat-route-service.ts")

  it("必须提前创建 reasoningTrace 对象并复用同一 traceId", () => {
    // 提前创建
    expect(src).toMatch(/const reasoningTrace = createTrace\(\{/)
    // 复用：将 createTrace 注入 Hermes kernel
    expect(src).toMatch(/createTrace:\s*\(\)\s*=>\s*reasoningTrace/)
  })

  it("流式结束后必须调用 finalizeTrace 与 saveReasoningTrace", () => {
    expect(src).toMatch(/finalizeTrace\(reasoningTrace\);\s*\n\s*await saveReasoningTrace\(reasoningTrace\);/)
  })

  it("saveReasoningTrace 失败必须记录 warn 且不阻断响应", () => {
    expect(src).toMatch(/catch\s*\(\s*tracePersistErr\s*\)/)
    expect(src).toMatch(/reasoning trace 持久化失败（不阻断响应）/)
    expect(src).toMatch(/logger\.warn\("\[chat\/route\] reasoning trace 持久化失败/)
  })
})

describe("UX-3: reasoning-trace.ts 持久化 API 契约", () => {
  const src = readSrc("src/lib/server/reasoning-trace.ts")

  it("必须导出 saveReasoningTrace 函数", () => {
    expect(src).toMatch(/export async function saveReasoningTrace\(/)
  })

  it("saveReasoningTrace 必须使用 upsert（幂等保存）", () => {
    expect(src).toMatch(/prisma\.reasoningTrace\.upsert\(/)
  })

  it("必须导出 getReasoningTrace 函数", () => {
    expect(src).toMatch(/export async function getReasoningTrace\(/)
  })

  it("getReasoningTrace 必须按 workspaceId 隔离", () => {
    expect(src).toMatch(/record\.workspaceId !== workspaceId/)
  })
})

describe("UX-3: use-conversation-projection.ts 404 降级契约", () => {
  const src = readSrc("src/hooks/use-conversation-projection.ts")

  it("必须定义 ProjectionNotFoundError 类", () => {
    expect(src).toMatch(/export class ProjectionNotFoundError extends Error/)
  })

  it("fetchProjection 遇到 404 必须抛出 ProjectionNotFoundError", () => {
    expect(src).toMatch(/if\s*\(\s*res\.status === 404\s*\)\s*\{\s*throw new ProjectionNotFoundError\(\)/)
  })

  it("hook 返回值必须暴露 isNotFound 状态", () => {
    expect(src).toMatch(/isNotFound:\s*query\.error instanceof ProjectionNotFoundError/)
  })
})

describe("UX-3: use-task-execution.ts 404 误报消除契约", () => {
  const src = readSrc("src/hooks/use-task-execution.ts")

  it("trace 查询 404 时必须检查 liveTrace 是否存在", () => {
    expect(src).toMatch(/if\s*\(\s*r\.status === 404\s*\)/)
    expect(src).toMatch(/const hasLiveTrace = \(liveTrace\?\.steps\?\.length \?\? 0\) > 0/)
  })

  it("有 liveTrace 时不应设置错误", () => {
    expect(src).toMatch(/if\s*\(\s*hasLiveTrace\s*\)\s*\{[\s\S]*?setError\(null\)/)
  })
})
