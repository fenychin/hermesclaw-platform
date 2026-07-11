/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { prewarmAuthEndpoints, DEV_AUTH_PREWARM_ENDPOINTS } from "../instrumentation"

/**
 * 回归测试 - v3.44.05-dev 修复 ClientFetchError
 *
 * 历史背景：
 *   b547c324 修复了 /api/auth/session 的 ClientFetchError（SessionProvider._getSession），
 *   但 signIn() 内部还会调用 getProviders() + getCsrfToken() 触发对
 *   /api/auth/providers 和 /api/auth/csrf 的 fetch —— 这两个端点未在
 *   instrumentation.ts 中预热，仍然会在 Turbopack 冷编译窗口命中 HTML 响应，
 *   复现 ClientFetchError。
 *
 * [长期红线] 用例覆盖：
 *   L1. 三个端点全部覆盖：providers/csrf 不能被遗漏（regression of b547c324）
 *   L2. HTML 响应（DOCTYPE 开头）必须被识别为"未就绪"并触发重试
 *   L3. JSON 响应（{ 开头 或 null）必须被识别为"已就绪"并停止重试
 *   L4. 单端点失败不影响其他端点（Promise.all 隔离）
 *   L5. abort signal 立即终止 in-flight 预热
 *   L6. 整体静默失败不抛异常（dev server 不能因预热崩溃）
 */
describe("[长期红线] instrumentation auth pre-warm (v3.44.05-dev)", () => {
  let mockFetch: ReturnType<typeof vi.fn>
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mockFetch = vi.fn()
    // @ts-expect-error - global fetch override for test
    globalThis.fetch = mockFetch
    consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => {})
    consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ---- L1: 端点清单 ----
  it("[L1] DEV_AUTH_PREWARM_ENDPOINTS 必须包含 session/providers/csrf 三个端点", () => {
    expect(DEV_AUTH_PREWARM_ENDPOINTS).toEqual([
      "/api/auth/session",
      "/api/auth/providers",
      "/api/auth/csrf",
    ])
  })

  it("[L1] prewarmAuthEndpoints 默认调用全部三个端点", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve("{}"),
    })

    await prewarmAuthEndpoints(3000)

    const calledPaths = mockFetch.mock.calls.map((c) => c[0] as string)
    expect(calledPaths).toContain("http://localhost:3000/api/auth/session")
    expect(calledPaths).toContain("http://localhost:3000/api/auth/providers")
    expect(calledPaths).toContain("http://localhost:3000/api/auth/csrf")
  })

  // ---- L2: HTML 响应识别 ----
  it("[L2] 响应以 <!DOCTYPE 开头（HTML）必须重试", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () =>
        Promise.resolve(
          "<!DOCTYPE html><html><body>Compiling...</body></html>",
        ),
    })

    const result = await prewarmAuthEndpoints(3000, ["/api/auth/session"])

    // 应至少调用 2 次（首次 + 1 次重试）
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(result.ok).toHaveLength(0)
    expect(result.failed).toContain("/api/auth/session")
  })

  // ---- L3: JSON 响应识别 ----
  it("[L3] 响应以 { 开头（JSON object）必须识别为已就绪", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('{"user":null,"expires":""}'),
    })

    const result = await prewarmAuthEndpoints(3000, ["/api/auth/session"])

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(result.ok).toEqual(["/api/auth/session"])
    expect(result.failed).toHaveLength(0)
  })

  it("[L3] 响应为字面量 null（已注销 session）必须识别为已就绪", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve("null"),
    })

    const result = await prewarmAuthEndpoints(3000, ["/api/auth/session"])

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(result.ok).toEqual(["/api/auth/session"])
  })

  it("[L3] 响应为空字符串必须识别为未就绪（兜底防回归）", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(""),
    })

    const result = await prewarmAuthEndpoints(3000, ["/api/auth/session"])

    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(result.failed).toContain("/api/auth/session")
  })

  // ---- L4: 端点隔离 ----
  it("[L4] providers/csrf 中一个失败不影响 session 预热", async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/session")) {
        return { ok: true, text: () => Promise.resolve("{}") }
      }
      // providers/csrf 模拟 Turbopack 冷编译持续返回 HTML
      return {
        ok: true,
        text: () =>
          Promise.resolve("<!DOCTYPE html><html><body>Compiling</body></html>"),
      }
    })

    const result = await prewarmAuthEndpoints(3000)

    expect(result.ok).toEqual(["/api/auth/session"])
    expect(result.failed).toEqual(
      expect.arrayContaining(["/api/auth/providers", "/api/auth/csrf"]),
    )
    // 应记录 partial warn
    expect(consoleWarnSpy).toHaveBeenCalled()
  })

  // ---- L5: abort signal ----
  it("[L5] AbortSignal.aborted=true 立即终止预热", async () => {
    const controller = new AbortController()
    mockFetch.mockImplementation(async () => {
      // 模拟 fetch 被 abort
      controller.abort()
      throw new Error("aborted")
    })

    const result = await prewarmAuthEndpoints(
      3000,
      ["/api/auth/session", "/api/auth/providers", "/api/auth/csrf"],
      { signal: controller.signal },
    )

    expect(result.ok).toHaveLength(0)
    expect(result.failed.length).toBeGreaterThan(0)
  })

  // ---- L6: 整体静默失败 ----
  it("[L6] 全部端点抛网络错误不向上抛出异常", async () => {
    mockFetch.mockRejectedValue(new Error("ECONNREFUSED"))

    // 不应在测试中抛错
    const result = await prewarmAuthEndpoints(3000)

    expect(result.ok).toHaveLength(0)
    expect(result.failed).toHaveLength(3)
  })

  it("[L6] 全部端点都返回 5xx 必须归入 failed 但不抛错", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve("Internal Server Error"),
    })

    const result = await prewarmAuthEndpoints(3000)

    expect(result.ok).toHaveLength(0)
    expect(result.failed).toHaveLength(3)
  })

  // ---- 集成：典型 Turbopack 冷编译场景 ----
  it("[integration] 模拟 session 端点先返回 HTML（编译中），第二次返回 JSON（编译完成）", async () => {
    let callCount = 0
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/session")) {
        callCount++
        if (callCount === 1) {
          // 第一次：冷编译中
          return {
            ok: true,
            text: () => Promise.resolve("<!DOCTYPE html><body>Compiling</body>"),
          }
        }
        // 第二次：编译完成
        return { ok: true, text: () => Promise.resolve('{"user":null}') }
      }
      // 其他端点立即就绪
      return { ok: true, text: () => Promise.resolve("{}") }
    })

    const result = await prewarmAuthEndpoints(3000)

    expect(result.ok).toEqual(
      expect.arrayContaining([
        "/api/auth/session",
        "/api/auth/providers",
        "/api/auth/csrf",
      ]),
    )
    expect(result.failed).toHaveLength(0)
  })

  // ---- Edge Runtime 兼容（v3.44.05-dev 二次修复） ----
  it("[L7] register() 在 Edge Runtime 下不能调用 process.once（防 instrumentation 加载崩溃）", async () => {
    // 模拟 Edge Runtime：process.versions.node 不存在、process.once 不可用
    const originalProcess = globalThis.process
    const edgeMockProcess: any = { env: { NODE_ENV: "development" } }
    // 故意不提供 once/on/versions.node
    globalThis.process = edgeMockProcess

    try {
      // 动态 import 避免在 Node 测试环境下污染
      const mod = await import("../instrumentation")
      // 模拟 register() 调用：必须不抛错
      await expect(mod.register()).resolves.not.toThrow()
    } finally {
      globalThis.process = originalProcess
    }
  })
})
