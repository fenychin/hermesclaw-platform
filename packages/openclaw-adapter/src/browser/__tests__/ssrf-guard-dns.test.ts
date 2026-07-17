/**
 * SSRF Guard 单元测试（P0-4 修复验证）
 *
 * 覆盖场景：
 * 1. checkSsrf 字面值校验：私网IP / CGNAT / link-local / metadata 端点 / 协议白名单 / userinfo / 端口
 * 2. checkSsrfWithDns DNS 解析校验：防 DNS rebinding（mock dns.promises.lookup）
 * 3. fetchWithSsrfGuard 高阶函数：重定向逐跳校验 / 循环检测 / 超时
 * 4. checkRedirectSsrf 重定向目标校验
 *
 * 不发真实网络请求；fetch 与 dns 均通过 vi.mock 替换。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ─── Mock fetch（fetchWithSsrfGuard 内部使用全局 fetch） ─────────────
const fetchMock = vi.fn()
vi.stubGlobal("fetch", fetchMock)

// ─── Mock dns.promises.lookup（checkSsrfWithDns 使用） ───────────────
// 注意：必须在 import ssrf-guard 之前 mock，因为 ssrf-guard 顶层 import dns
vi.mock("node:dns", () => ({
  promises: {
    lookup: vi.fn(),
  },
}))

import { checkSsrf, checkRedirectSsrf, checkSsrfWithDns, fetchWithSsrfGuard } from "../ssrf-guard"
import { promises as dnsPromises } from "node:dns"

const dnsLookupMock = dnsPromises.lookup as unknown as ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock.mockReset()
  dnsLookupMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

// ═══════════════════════════════════════════════════════════════════
// 1. checkSsrf 字面值校验
// ═══════════════════════════════════════════════════════════════════

describe("checkSsrf — 字面值校验", () => {
  it("允许公网 https URL", () => {
    expect(checkSsrf("https://example.com/path?q=1").ok).toBe(true)
    expect(checkSsrf("http://example.com").ok).toBe(true)
  })

  it("拒绝空 URL", () => {
    expect(checkSsrf("").ok).toBe(false)
    expect(checkSsrf(null as unknown as string).ok).toBe(false)
  })

  it("拒绝非法 URL 格式", () => {
    expect(checkSsrf("not a url").ok).toBe(false)
    expect(checkSsrf("://missing-protocol").ok).toBe(false)
  })

  // ─── 协议白名单 ────────────────────────────────────────
  it("拒绝非 http(s) 协议", () => {
    expect(checkSsrf("file:///etc/passwd").ok).toBe(false)
    expect(checkSsrf("ftp://example.com").ok).toBe(false)
    expect(checkSsrf("gopher://example.com").ok).toBe(false)
    expect(checkSsrf("javascript:alert(1)").ok).toBe(false)
    expect(checkSsrf("data:text/html,<script>").ok).toBe(false)
  })

  // ─── 私网 IPv4 ─────────────────────────────────────────
  it("拒绝私网 10.0.0.0/8", () => {
    const r = checkSsrf("http://10.0.0.1/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("private-10")
  })

  it("拒绝私网 172.16.0.0/12（含边界 16 和 31）", () => {
    expect(checkSsrf("http://172.16.0.1/").ok).toBe(false)
    expect(checkSsrf("http://172.31.255.255/").ok).toBe(false)
  })

  it("允许 172.32.x.x（不在私网范围）", () => {
    expect(checkSsrf("http://172.32.0.1/").ok).toBe(true)
  })

  it("拒绝私网 192.168.0.0/16", () => {
    const r = checkSsrf("http://192.168.1.1/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("private-192")
  })

  it("拒绝 loopback 127.0.0.0/8", () => {
    expect(checkSsrf("http://127.0.0.1/").ok).toBe(false)
    expect(checkSsrf("http://127.255.255.255/").ok).toBe(false)
  })

  // ─── CGNAT 100.64.0.0/10 (RFC 6598) ─────────────────
  it("拒绝 CGNAT 100.64.0.0/10（含边界 64 和 127）", () => {
    const r = checkSsrf("http://100.64.0.1/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("cgnat-100-64")
    expect(checkSsrf("http://100.127.255.255/").ok).toBe(false)
  })

  it("允许 100.63.x.x 和 100.128.x.x（不在 CGNAT 范围）", () => {
    expect(checkSsrf("http://100.63.0.1/").ok).toBe(true)
    expect(checkSsrf("http://100.128.0.1/").ok).toBe(true)
  })

  // ─── link-local 169.254.0.0/16（含云元数据端点） ─────
  it("拒绝 link-local 169.254.0.0/16", () => {
    expect(checkSsrf("http://169.254.0.1/").ok).toBe(false)
  })

  it("拒绝 AWS metadata 169.254.169.254", () => {
    const r = checkSsrf("http://169.254.169.254/latest/meta-data/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("link-local")
  })

  // ─── 元数据 hostname 黑名单 ──────────────────────────
  it("拒绝 metadata.google.internal", () => {
    const r = checkSsrf("http://metadata.google.internal/computeMetadata/v1/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("metadata.google.internal")
  })

  // ─── IPv6 ────────────────────────────────────────────
  it("拒绝 IPv6 loopback ::1", () => {
    expect(checkSsrf("http://[::1]/").ok).toBe(false)
  })

  it("拒绝 IPv6 link-local fe80::/10", () => {
    expect(checkSsrf("http://[fe80::1]/").ok).toBe(false)
  })

  it("拒绝 IPv6 unique local fc00::/7", () => {
    expect(checkSsrf("http://[fc00::1]/").ok).toBe(false)
    expect(checkSsrf("http://[fd00::1]/").ok).toBe(false)
  })

  it("拒绝 AWS metadata IPv6 fd00:ec2::254", () => {
    expect(checkSsrf("http://[fd00:ec2::254]/").ok).toBe(false)
  })

  // ─── localhost 变体 ─────────────────────────────────
  it("拒绝 localhost 及其变体", () => {
    expect(checkSsrf("http://localhost/").ok).toBe(false)
    expect(checkSsrf("http://localhost./").ok).toBe(false)
    expect(checkSsrf("http://sub.localhost/").ok).toBe(false)
  })

  // ─── userinfo 注入 ──────────────────────────────────
  it("拒绝 URL 含 userinfo", () => {
    expect(checkSsrf("http://user:pass@example.com/").ok).toBe(false)
    expect(checkSsrf("https://admin:admin@127.0.0.1/").ok).toBe(false)
  })

  // ─── 端口校验 ───────────────────────────────────────
  it("拒绝非标准端口", () => {
    expect(checkSsrf("http://example.com:6379/").ok).toBe(false) // Redis
    expect(checkSsrf("http://example.com:3306/").ok).toBe(false) // MySQL
    expect(checkSsrf("http://example.com:22/").ok).toBe(false) // SSH
  })

  it("允许标准 Web 端口", () => {
    expect(checkSsrf("http://example.com:80/").ok).toBe(true)
    expect(checkSsrf("https://example.com:443/").ok).toBe(true)
    expect(checkSsrf("http://example.com:8080/").ok).toBe(true)
    expect(checkSsrf("http://example.com:3000/").ok).toBe(true)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 2. checkSsrfWithDns DNS 解析校验
// ═══════════════════════════════════════════════════════════════════

describe("checkSsrfWithDns — DNS 解析校验", () => {
  it("公网域名解析到公网 IP — 通过", async () => {
    dnsLookupMock.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
    ])
    const r = await checkSsrfWithDns("https://example.com/")
    expect(r.ok).toBe(true)
    expect(r.resolvedIp).toBe("93.184.216.34")
  })

  it("公网域名解析到私网 IP — 拒绝（防 DNS rebinding）", async () => {
    dnsLookupMock.mockResolvedValueOnce([
      { address: "10.0.0.1", family: 4 },
    ])
    const r = await checkSsrfWithDns("https://evil.com/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("10.0.0.1")
    expect(r.reason).toContain("private-10")
    expect(r.resolvedIp).toBe("10.0.0.1")
  })

  it("域名解析到 169.254.169.254 — 拒绝（云元数据）", async () => {
    dnsLookupMock.mockResolvedValueOnce([
      { address: "169.254.169.254", family: 4 },
    ])
    const r = await checkSsrfWithDns("https://metadata-attack.com/")
    expect(r.ok).toBe(false)
    expect(r.resolvedIp).toBe("169.254.169.254")
  })

  it("多 A 记录中任一指向私网 — 拒绝", async () => {
    dnsLookupMock.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ])
    const r = await checkSsrfWithDns("https://mixed.com/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("127.0.0.1")
  })

  it("DNS 解析失败 — 拒绝并返回原因", async () => {
    dnsLookupMock.mockRejectedValueOnce(new Error("ENOTFOUND"))
    const r = await checkSsrfWithDns("https://nonexistent.invalid/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("DNS 解析失败")
    expect(r.reason).toContain("ENOTFOUND")
  })

  it("DNS 解析返回空地址 — 拒绝", async () => {
    dnsLookupMock.mockResolvedValueOnce([])
    const r = await checkSsrfWithDns("https://empty.com/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("空地址")
  })

  it("IP 字面值 URL 跳过 DNS 解析（已由 checkSsrf 校验）", async () => {
    // 不应调用 dns.lookup
    const r = await checkSsrfWithDns("https://93.184.216.34/")
    expect(r.ok).toBe(true)
    expect(dnsLookupMock).not.toHaveBeenCalled()
    expect(r.resolvedIp).toBe("93.184.216.34")
  })

  it("字面值校验失败时不再做 DNS 解析", async () => {
    const r = await checkSsrfWithDns("file:///etc/passwd")
    expect(r.ok).toBe(false)
    expect(dnsLookupMock).not.toHaveBeenCalled()
  })
})

// ═══════════════════════════════════════════════════════════════════
// 3. checkRedirectSsrf 重定向目标校验
// ═══════════════════════════════════════════════════════════════════

describe("checkRedirectSsrf — 重定向目标校验", () => {
  it("重定向到公网 — 通过", () => {
    expect(checkRedirectSsrf("https://other.com/", "https://example.com/").ok).toBe(true)
  })

  it("重定向到内网 — 拒绝，原因含原始 URL", () => {
    const r = checkRedirectSsrf("http://127.0.0.1/", "https://example.com/")
    expect(r.ok).toBe(false)
    expect(r.reason).toContain("127.0.0.1")
    expect(r.reason).toContain("example.com")
  })

  it("重定向到 metadata 端点 — 拒绝", () => {
    const r = checkRedirectSsrf("http://169.254.169.254/", "https://example.com/")
    expect(r.ok).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 4. fetchWithSsrfGuard 高阶函数
// ═══════════════════════════════════════════════════════════════════

describe("fetchWithSsrfGuard — 带 SSRF 防护的 fetch", () => {
  it("公网 URL 200 响应 — 成功", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    const mockResponse = new Response("OK", { status: 200 })
    fetchMock.mockResolvedValueOnce(mockResponse)

    const result = await fetchWithSsrfGuard("https://example.com/")

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.response).toBe(mockResponse)
      expect(result.finalUrl).toBe("https://example.com/")
      expect(result.redirectCount).toBe(0)
      expect(result.resolvedIp).toBe("93.184.216.34")
    }
    // 验证 fetch 用了 redirect: "manual"
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/",
      expect.objectContaining({ redirect: "manual" }),
    )
  })

  it("初始 URL 字面值 SSRF 拒绝 — 不发起 fetch", async () => {
    const result = await fetchWithSsrfGuard("http://127.0.0.1:6379/")

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("ssrf_blocked")
      expect(result.detail).toContain("127.0.0.1")
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(dnsLookupMock).not.toHaveBeenCalled()
  })

  it("DNS 解析到内网 — 拒绝，不发起 fetch", async () => {
    dnsLookupMock.mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }])

    const result = await fetchWithSsrfGuard("https://evil.com/")

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("ssrf_blocked")
      expect(result.detail).toContain("10.0.0.1")
      expect(result.resolvedIp).toBe("10.0.0.1")
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("重定向到内网 — 逐跳校验拒绝", async () => {
    // 初始 URL 公网
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])

    // 第一次 fetch 返回 302 重定向到 127.0.0.1
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/admin" },
      }),
    )

    const result = await fetchWithSsrfGuard("https://evil-redirect.com/")

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("ssrf_blocked")
      expect(result.detail).toContain("127.0.0.1")
    }
    // 只发起了 1 次 fetch（重定向目标未发起）
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("多次重定向最终到公网 — 成功，redirectCount 正确", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])

    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: "https://middle.com/" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://final.com/" } }),
      )
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))

    const result = await fetchWithSsrfGuard("https://start.com/")

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.redirectCount).toBe(2)
      expect(result.finalUrl).toBe("https://final.com/")
    }
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it("重定向循环 — 拒绝", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])

    // A → B → A → B ... 循环
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://b.com/" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://a.com/" } }),
      )

    const result = await fetchWithSsrfGuard("https://a.com/")

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("redirect_loop")
    }
  })

  it("重定向次数超限 — 拒绝", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])

    // 每次都重定向到自身 + 查询参数变化（绕过循环检测）
    let count = 0
    fetchMock.mockImplementation(() => {
      count++
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: `https://loop.com/?n=${count}` },
        }),
      )
    })

    const result = await fetchWithSsrfGuard("https://loop.com/", { maxRedirects: 3 })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("redirect_limit_exceeded")
      expect(result.detail).toContain("3")
    }
  })

  it("fetch 超时 — 返回 timeout failureReason", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    fetchMock.mockImplementationOnce((_url, init) => {
      return new Promise((_resolve, reject) => {
        // 监听 abort
        if (init?.signal) {
          init.signal.addEventListener("abort", () => {
            const err = new Error("The operation was aborted")
            err.name = "AbortError"
            reject(err)
          })
        }
      })
    })

    const result = await fetchWithSsrfGuard("https://slow.com/", { timeoutMs: 50 })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("timeout")
    }
  })

  it("fetch 网络错误 — 返回 fetch_error failureReason", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"))

    const result = await fetchWithSsrfGuard("https://unreachable.com/")

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failureReason).toBe("fetch_error")
      expect(result.detail).toContain("ECONNREFUSED")
    }
  })

  it("3xx 响应无 Location header — 视为最终响应", async () => {
    dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }))

    const result = await fetchWithSsrfGuard("https://example.com/")

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.redirectCount).toBe(0)
    }
  })
})
