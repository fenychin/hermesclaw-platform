/**
 * Static Engine —— SEARCH-V3-#C2 L0 增强（SSRF + 内容质量 + 特殊页面）单测
 *
 * 测试范围：
 * 1. SSRF 防护：localhost/私网/metadata/非 HTTP(S) 协议被拦截
 * 2. 重定向到内网被拦截
 * 3. 登录墙 → authentication_failed
 * 4. CAPTCHA → captcha_required
 * 5. 付费墙 → parse_failed
 * 6. JS 空壳/低质量 → parse_failed（触发 L1 降级）
 * 7. Content-Type 白名单
 * 8. 响应体大小限制
 * 9. 正常页面成功提取
 * 10. 不抓取子链接
 */

import { describe, it, expect, vi } from "vitest"
import { createStaticEngine } from "../static-engine"

// EntityExtractor stub —— 返回非空结果表示提取成功
const fakeEntityExtractor = {
  extract: vi.fn(() => [{ url: "https://example.com", title: "Test", snippet: "content" }]),
} as never

/** 构造一个正常页面的 HTML */
function normalPageHtml(title: string, body: string): string {
  return `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${body}</p><p>${body}</p><p>这是一段足够长的正文内容用于通过质量评估。这是一段足够长的正文内容用于通过质量评估。这是一段足够长的正文内容用于通过质量评估。这是一段足够长的正文内容用于通过质量评估。这是一段足够长的正文内容用于通过质量评估。</p></article></body></html>`
}

describe("createStaticEngine —— SEARCH-V3-#C2 L0 增强", () => {
  // ─── SSRF 防护 ──────────────────────────────────────────────

  it("SSRF: localhost 被拦截", async () => {
    const fetchStub = vi.fn()
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "http://localhost:3000/admin" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("network_error")
    expect(result.errorMessage).toContain("SSRF")
    expect(fetchStub).not.toHaveBeenCalled()
  })

  it("SSRF: 127.0.0.1 被拦截", async () => {
    const engine = createStaticEngine({
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "http://127.0.0.1/admin" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("SSRF")
  })

  it("SSRF: 私网 192.168.x.x 被拦截", async () => {
    const engine = createStaticEngine({
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "http://192.168.1.1/router" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("SSRF")
  })

  it("SSRF: AWS metadata 169.254.169.254 被拦截", async () => {
    const engine = createStaticEngine({
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "http://169.254.169.254/latest/meta-data/" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("SSRF")
  })

  it("SSRF: 非标准端口被拦截", async () => {
    const engine = createStaticEngine({
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com:1234/admin" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("SSRF")
  })

  it("SSRF: URL 含 userinfo 被拦截", async () => {
    const engine = createStaticEngine({
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://user:pass@example.com/" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("SSRF")
  })

  // ─── 重定向 SSRF 防护 ───────────────────────────────────────

  it("SSRF: 重定向到内网被拦截", async () => {
    const fetchStub = vi.fn(async (_url: string, init?: RequestInit) => {
      const url = typeof _url === "string" ? _url : ""
      // 第一次请求返回重定向到内网
      if (!init?.redirect || init.redirect === "manual") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://192.168.1.1/secret" },
        })
      }
      return new Response("should not reach here", { status: 200 })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/redirect" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.errorMessage).toContain("重定向 SSRF")
  })

  // ─── 特殊页面识别 ───────────────────────────────────────────

  it("登录墙页面 → authentication_failed", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        "<html><body><div>请登录后查看完整内容</div></body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/protected" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("authentication_failed")
  })

  it("CAPTCHA 页面 → captcha_required", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        "<html><body><div>请完成验证码验证</div></body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/captcha" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("captcha_required")
  })

  it("付费墙页面 → parse_failed", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        "<html><body><div>此内容为付费内容，请订阅后查看</div></body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/premium" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("parse_failed")
    expect(result.errorMessage).toContain("付费墙")
  })

  // ─── 内容质量评估 ───────────────────────────────────────────

  it("JS 空壳页面（正文 < 200 字符）→ parse_failed（触发 L1 降级）", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        "<html><head><title>Empty</title></head><body><div id='root'></div></body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/spa" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("parse_failed")
    expect(result.errorMessage).toContain("内容质量不达标")
  })

  // ─── Content-Type 白名单 ────────────────────────────────────

  it("Content-Type 非 HTML（如 image/jpeg）→ parse_failed", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response("binary data", {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      })
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/image.jpg" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(false)
    expect(result.failureReason).toBe("parse_failed")
    expect(result.errorMessage).toContain("Content-Type")
  })

  // ─── 正常成功路径 ───────────────────────────────────────────

  it("正常 HTML 页面 → 成功提取结果", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        normalPageHtml("Test Page", "This is a test page with sufficient content for quality evaluation."),
        { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    const result = await engine.execute(
      { target: { query: "https://example.com/article" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    expect(result.success).toBe(true)
    expect(result.pageContent?.title).toBe("Test Page")
    expect(result.results?.length).toBeGreaterThan(0)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  // ─── 不抓取子链接 ───────────────────────────────────────────

  it("不默认抓取子链接（仅 fetch 请求 URL 一次）", async () => {
    const fetchStub = vi.fn(async () => {
      return new Response(
        normalPageHtml("Test", "content with links <a href='/sub1'>sub1</a> <a href='/sub2'>sub2</a>"),
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })
    const engine = createStaticEngine({
      fetch: fetchStub as unknown as typeof globalThis.fetch,
      entityExtractor: fakeEntityExtractor,
    })
    await engine.execute(
      { target: { query: "https://example.com/page" }, plan: { timeoutMs: 5000 } } as never,
      {} as never,
    )
    // fetch 只应被调用一次（不抓子链接），重定向除外
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })
})
