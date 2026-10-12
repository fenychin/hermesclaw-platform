/**
 * tinyfish-client 测试 — TinyFish Search 首选源客户端
 *
 * 覆盖：
 * 1. 未配置 TINYFISH_API_KEY → 返回空数组（不调用 fetch）
 * 2. RESTRICTED 查询 → 阻断外发（返回空数组、不调用 fetch），Fail Closed
 * 3. 正常查询 → 调用 fetch、解析结果、映射为 TinyFishSearchItem
 * 4. HTTP 错误 → 返回空数组（静默降级）
 * 5. PII 查询 → 外发前先脱敏（fetch 收到 [EMAIL] 而非原始邮箱）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  isTinyfishAvailable,
  tinyfishSearch,
} from "../tinyfish-client"

// G5：mock 外部搜索策略，控制租户开关
vi.mock("../external-search-policy", () => ({
  resolveExternalSearchPolicy: vi.fn(),
  isClassificationAllowed: vi.fn(() => true),
  DEFAULT_EXTERNAL_SEARCH_POLICY: { enabled: true, classificationCeiling: "PUBLIC" },
}))
import { resolveExternalSearchPolicy } from "../external-search-policy"

describe("tinyfishSearch · TinyFish 首选源客户端", () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("未配置 TINYFISH_API_KEY → 返回空数组，不调用 fetch", async () => {
    // vitest.config.ts 会加载 .env.local，本机若配置了 Key 会污染此用例，显式置空
    vi.stubEnv("TINYFISH_API_KEY", "")
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const result = await tinyfishSearch("任何查询")
    expect(result).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("isTinyfishAvailable 反映 key 配置", () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    expect(isTinyfishAvailable()).toBe(true)
    vi.stubEnv("TINYFISH_API_KEY", "")
    expect(isTinyfishAvailable()).toBe(false)
    vi.unstubAllEnvs()
  })

  it("RESTRICTED 查询 → 阻断外发（Fail Closed），不调用 fetch", async () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const result = await tinyfishSearch("验证 api_key=sk-abc123def456 是否泄露")
    expect(result).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("正常查询 → 调用 fetch 并解析结果", async () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    const responseBody = {
      query: "测试",
      results: [
        { position: 1, site_name: "example.com", title: "标题A", snippet: "摘要A", url: "https://example.com/a" },
        { position: 2, title: "标题B", snippet: "摘要B", url: "https://example.com/b" },
        { title: "无URL", snippet: "忽略" },
      ],
      total_results: 2,
    }
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(responseBody), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await tinyfishSearch("测试查询", { maxResults: 5 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain("api.search.tinyfish.ai")
    expect(url).toContain("query=")
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ title: "标题A", url: "https://example.com/a", snippet: "摘要A", siteName: "example.com" })
    // 无 http 前缀的 url 被过滤
    expect(result.every((r) => r.url.startsWith("http"))).toBe(true)
  })

  it("HTTP 上游错误 → 返回空数组（静默降级，不抛错）", async () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    const fetchMock = vi.fn().mockResolvedValue(new Response("boom", { status: 500 }))
    vi.stubGlobal("fetch", fetchMock)
    const result = await tinyfishSearch("查询")
    expect(result).toEqual([])
  })

  it("PII 查询 → 外发前先脱敏（fetch 收到 [EMAIL] 而非原文）", async () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ query: "x", results: [], total_results: 0 }), { status: 200 }),
    )
    vi.stubGlobal("fetch", fetchMock)

    await tinyfishSearch("请查 zhangsan@example.com 的公开信息")

    const [url] = fetchMock.mock.calls[0] as [string]
    const decoded = decodeURIComponent(url)
    expect(decoded).toContain("[EMAIL]")
    expect(decoded).not.toContain("zhangsan@example.com")
  })

  it("G5：租户关闭外部搜索 → workspaceId 下跳过外发，不调用 fetch", async () => {
    vi.stubEnv("TINYFISH_API_KEY", "test-key")
    vi.mocked(resolveExternalSearchPolicy).mockResolvedValue({
      enabled: false,
      classificationCeiling: "PUBLIC",
    })
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const result = await tinyfishSearch("公开查询", { workspaceId: "ws-secure" })
    expect(result).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(resolveExternalSearchPolicy).toHaveBeenCalledWith("ws-secure")
  })
})