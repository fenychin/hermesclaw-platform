/**
 * Static Engine —— CF challenge 识别单测（SEARCH-P2-#101）
 */

import { describe, it, expect, vi } from "vitest"
import { createStaticEngine } from "../static-engine"

// EntityExtractor stub
const fakeEntityExtractor = {
  extract: vi.fn(() => []),
} as never

describe("createStaticEngine —— CF challenge 识别（SEARCH-P2-#101）", () => {
  it("CF 挑战页面（200 + Server=cloudflare + body 'Just a moment…'）→ cloudflare_challenge", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response("<html><body>Just a moment...</body></html>", {
        status: 200,
        headers: {
          Server: "cloudflare",
          "cf-mitigated": "1",
          "Content-Type": "text/html",
        },
      })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      {
        target: { query: "https://example.com" },
        plan: { timeoutMs: 5000 },
      } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("cloudflare_challenge")
    expect(result.errorMessage).toContain("Server=cloudflare")
  })

  it("CF body 含 'cf-browser-verification' → cloudflare_challenge（即使无 server header）", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response("<body>cf-browser-verification</body>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      {
        target: { query: "https://example.com" },
        plan: { timeoutMs: 5000 },
      } as never,
      {} as never,
    )
    expect(result.failureReason).toBe("cloudflare_challenge")
  })

  it("HTTP 403 → authentication_failed（SEARCH-V3-#C2：更精确的状态码分类）", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response("forbidden", { status: 403, headers: { "Content-Type": "text/html" } })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      {
        target: { query: "https://example.com" },
        plan: { timeoutMs: 5000 },
      } as never,
      {} as never,
    )
    expect(result.failureReason).toBe("authentication_failed")
  })

  it("HTTP 503 → engine_unavailable（服务器错误）", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response("service unavailable", { status: 503, headers: { "Content-Type": "text/html" } })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      {
        target: { query: "https://example.com" },
        plan: { timeoutMs: 5000 },
      } as never,
      {} as never,
    )
    expect(result.failureReason).toBe("engine_unavailable")
  })
})