/**
 * UX-4 链接安全校验单元测试。
 *
 * 覆盖：http/https 放行、危险协议拦截、无效 URL 拦截。
 */
import { describe, it, expect } from "vitest"
import { verifyLink } from "../use-link-verification"

describe("verifyLink —— UX-4 前端链接协议校验", () => {
  it("放行 https 链接", () => {
    const result = verifyLink("https://example.com/path?q=1")
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.url).toBe("https://example.com/path?q=1")
    }
  })

  it("放行 http 链接", () => {
    const result = verifyLink("http://example.com")
    expect(result.ok).toBe(true)
  })

  it("拦截 javascript: 协议", () => {
    const result = verifyLink("javascript:alert('xss')")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-protocol")
    }
  })

  it("拦截 data: 协议", () => {
    const result = verifyLink("data:text/html,<script>alert(1)</script>")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-protocol")
    }
  })

  it("拦截 file: 协议", () => {
    const result = verifyLink("file:///etc/passwd")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-protocol")
    }
  })

  it("拦截 vbscript: 与 about: 协议", () => {
    expect(verifyLink("vbscript:msgbox(1)").ok).toBe(false)
    expect(verifyLink("about:blank").ok).toBe(false)
  })

  it("拦截 blob: 协议", () => {
    const result = verifyLink("blob:https://example.com/abc-123")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-protocol")
    }
  })

  it("拦截未知协议", () => {
    const result = verifyLink("ftp://example.com/file.txt")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-protocol")
    }
  })

  it("拦截空字符串", () => {
    const result = verifyLink("")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-url")
    }
  })

  it("拦截畸形 URL", () => {
    const result = verifyLink("ht!tp://[invalid")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid-url")
    }
  })
})
