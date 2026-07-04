/**
 * search-url-builder 单元测试（P2 #10）
 *
 * 覆盖三类 URL 构造规则：
 * 1. target.query 是合法 http(s) URL → 直接返回
 * 2. target.allowedDomains[0] 存在 + query 非 URL → 拼成 https://<domain>/search?q=...
 * 3. 兜底 → https://www.google.com/search?q=...
 *
 * 边界：空 query / 非法 URL（javascript:、file:、raw text）/ 协议白名单拒绝 / query 已 URL 编码
 */
import { describe, it, expect } from "vitest"
import { buildSearchUrl, isHttpUrl } from "../search-url-builder"

describe("isHttpUrl", () => {
  it("识别 https URL", () => {
    expect(isHttpUrl("https://acme.com")).toBe(true)
    expect(isHttpUrl("https://acme.com/path?q=1")).toBe(true)
  })
  it("识别 http URL", () => {
    expect(isHttpUrl("http://acme.com")).toBe(true)
  })
  it("拒绝 javascript: / file: / data:", () => {
    expect(isHttpUrl("javascript:alert(1)")).toBe(false)
    expect(isHttpUrl("file:///etc/passwd")).toBe(false)
    expect(isHttpUrl("data:text/html,<script>")).toBe(false)
  })
  it("拒绝裸文本", () => {
    expect(isHttpUrl("ACME Corp")).toBe(false)
    expect(isHttpUrl("")).toBe(false)
    expect(isHttpUrl("acme.com")).toBe(false) // 没有 scheme
  })
})

describe("buildSearchUrl", () => {
  it("规则 1：query 是合法 URL 时直接返回", () => {
    const url = buildSearchUrl({ target: { query: "https://acme.example.com/about" } })
    expect(url).toBe("https://acme.example.com/about")
  })

  it("规则 1 优先于 allowedDomains：query 是 URL 时忽略 allowedDomains", () => {
    const url = buildSearchUrl({
      target: { query: "https://other.com", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://other.com")
  })

  it("规则 2：query 非 URL + allowedDomains[0] 存在 → 拼到 domain", () => {
    const url = buildSearchUrl({
      target: { query: "revenue 2025", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://acme.com/search?q=revenue%202025")
  })

  it("规则 2：allowedDomains 第一个元素被规范化（去协议/去斜杠）", () => {
    const url = buildSearchUrl({
      target: { query: "ACME", allowedDomains: ["https://acme.com/"] },
    })
    expect(url).toBe("https://acme.com/search?q=ACME")
  })

  it("规则 2：allowedDomains 非 http(s) 时回退到规则 3", () => {
    const url = buildSearchUrl({
      target: { query: "ACME", allowedDomains: ["javascript:alert(1)"] },
    })
    expect(url).toBe("https://www.google.com/search?q=ACME")
  })

  it("规则 3：纯搜索词 → Google search", () => {
    const url = buildSearchUrl({ target: { query: "ACME Corp 联系方式" } })
    expect(url).toBe("https://www.google.com/search?q=ACME%20Corp%20%E8%81%94%E7%B3%BB%E6%96%B9%E5%BC%8F")
  })

  it("规则 3：自定义 defaultSearchEngine", () => {
    const url = buildSearchUrl({
      target: { query: "ACME" },
      defaultSearchEngine: "https://www.bing.com/search",
    })
    expect(url).toBe("https://www.bing.com/search?q=ACME")
  })

  it("规则 3：defaultSearchEngine 自带 query string 时用 & 分隔", () => {
    const url = buildSearchUrl({
      target: { query: "ACME" },
      defaultSearchEngine: "https://duckduckgo.com/?t=h_",
    })
    expect(url).toBe("https://duckduckgo.com/?t=h_&q=ACME")
  })

  it("空 query + allowedDomains 时回退到规则 3", () => {
    const url = buildSearchUrl({
      target: { query: "   ", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://www.google.com/search?q=")
  })

  it("特殊字符正确编码（防止注入）", () => {
    const url = buildSearchUrl({
      target: { query: '<script>alert("xss")</script>' },
    })
    expect(url).not.toContain("<script>")
    expect(url).toContain("script%3E")
  })
})