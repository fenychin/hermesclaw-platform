// @vitest-environment node
/**
 * orchestrator-client 单元测试（2026-11-05 生产事故加固回归）。
 *
 * 生产实锤（2026-11-05 21:18-21:35）：§13.3 构建流程停非核心 sidecar，
 * browser-orchestrator 停机 17 分钟，用户点击【+】创建实时浏览器连续 5 次
 * 503「browser-orchestrator 服务不可达：fetch failed」——裸 fetch failed
 * 无底层 cause，定位被迫迂回 docker events + AuditLog。
 *
 * 本组测试锁定三道防线：
 *  1. 瞬时网络错误（DNS/连接拒绝，TypeError 家族）自动重试 2 次（400/800ms 退避）；
 *  2. 超时（DOMException TimeoutError）与业务码（409 capacity / start_timeout）绝不重试；
 *  3. 最终失败时错误消息必须携带底层 cause 码（ENOTFOUND 等）+ 部署维护窗口指引。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.hoisted(() => {
  // 模块顶层读取 ORCHESTRATOR_TOKEN：必须在 import 前注入，否则 fail-closed 直接抛「未配置」
  process.env.BROWSER_ORCHESTRATOR_TOKEN = process.env.BROWSER_ORCHESTRATOR_TOKEN || "test-token"
})

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import {
  ensureProfileContainerStarted,
  OrchestratorCapacityError,
  OrchestratorStartTimeoutError,
  OrchestratorUnavailableError,
} from "../orchestrator-client"

function fetchFailedWithCode(code: string): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(`getaddrinfo ${code} browser-orchestrator`), { code }),
  })
}

function okJsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("orchestrator-client：瞬时网络错误重试与 cause 透出", () => {
  const originalFetch = globalThis.fetch
  let mockFetch: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mockFetch = vi.fn()
    vi.stubGlobal("fetch", mockFetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.stubGlobal("fetch", originalFetch)
  })

  it("第 1 次瞬时网络失败 → 退避后重试成功（fetch 共 2 次调用，最终返回正常结果）", async () => {
    mockFetch
      .mockRejectedValueOnce(fetchFailedWithCode("ENOTFOUND"))
      .mockResolvedValueOnce(
        okJsonResponse({
          ok: true,
          container: "hermes-browser-x",
          cdpEndpoint: "http://hermes-browser-x:9222",
          vncWsEndpoint: "ws://hermes-browser-x:6080",
          vncPassword: "pw",
          reused: true,
        }),
      )

    const promise = ensureProfileContainerStarted("bp-row-1")
    await vi.advanceTimersByTimeAsync(1_000)
    const result = await promise

    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(result.container).toBe("hermes-browser-x")
    expect(result.reused).toBe(true)
  })

  it("连续 3 次瞬时网络失败 → 抛 UnavailableError，消息含底层原因码与部署维护指引", async () => {
    mockFetch.mockRejectedValue(fetchFailedWithCode("ENOTFOUND"))

    const promise = ensureProfileContainerStarted("bp-row-1").catch((e) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    const err = (await promise) as OrchestratorUnavailableError

    // 恰好 3 次尝试（1 + 2 重试），不无限重试掩盖分钟级停机
    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(err).toBeInstanceOf(OrchestratorUnavailableError)
    expect(err.message).toContain("browser-orchestrator 服务不可达")
    expect(err.message).toContain("ENOTFOUND")
    expect(err.message).toContain("部署维护")
  })

  it("ECONNREFUSED 同样触发重试与指引（容器停止的标志性原因码）", async () => {
    mockFetch.mockRejectedValue(fetchFailedWithCode("ECONNREFUSED"))

    const promise = ensureProfileContainerStarted("bp-row-1").catch((e) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    const err = (await promise) as OrchestratorUnavailableError

    expect(mockFetch).toHaveBeenCalledTimes(3)
    expect(err.message).toContain("ECONNREFUSED")
    expect(err.message).toContain("1-2 分钟后重试")
  })

  it("超时（DOMException TimeoutError）绝不重试：fetch 仅 1 次调用", async () => {
    mockFetch.mockRejectedValue(
      new DOMException("The operation was aborted due to timeout", "TimeoutError"),
    )

    const promise = ensureProfileContainerStarted("bp-row-1").catch((e) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    const err = (await promise) as OrchestratorUnavailableError

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(OrchestratorUnavailableError)
    expect(err.message).toContain("aborted due to timeout")
    // 超时不属于部署停机的 DNS/拒绝特征，不加维护窗口指引
    expect(err.message).not.toContain("部署维护")
  })

  it("409 capacity_exceeded → CapacityError 且不重试（业务信号，非网络故障）", async () => {
    mockFetch.mockResolvedValue(
      okJsonResponse({ ok: false, error: "并发已满", code: "capacity_exceeded" }, 409),
    )

    const promise = ensureProfileContainerStarted("bp-row-1").catch((e) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    const err = (await promise) as OrchestratorCapacityError

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(OrchestratorCapacityError)
  })

  it("start_timeout 业务码 → StartTimeoutError 且不重试", async () => {
    mockFetch.mockResolvedValue(
      okJsonResponse({ ok: false, error: "浏览器容器启动超时", code: "start_timeout" }, 504),
    )

    const promise = ensureProfileContainerStarted("bp-row-1").catch((e) => e)
    await vi.advanceTimersByTimeAsync(2_000)
    const err = (await promise) as OrchestratorStartTimeoutError

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(err).toBeInstanceOf(OrchestratorStartTimeoutError)
  })
})
