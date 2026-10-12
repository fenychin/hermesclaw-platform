/**
 * Search Cache — 缓存与去重单测（SEARCH-V3-#C6）
 *
 * 测试范围：
 * 1. URL 规范化（canonicalizeUrl）
 * 2. 缓存键生成（generateUrlCacheKey / generateSearchCacheKey）
 * 3. URL 去重（dedupByUrl）
 * 4. contentHash 去重（dedupByContentHash）
 * 5. snippet 相似度去重（dedupBySnippetSimilarity）
 * 6. 综合去重（dedupSearchResults）
 * 7. TTL 配置
 */

import { describe, it, expect } from "vitest"
import {
  canonicalizeUrl,
  generateUrlCacheKey,
  generateSearchCacheKey,
  dedupByUrl,
  dedupByContentHash,
  dedupBySnippetSimilarity,
  dedupSearchResults,
} from "../search-cache"

describe("Search Cache — SEARCH-V3-#C6", () => {
  // ─── URL 规范化 ─────────────────────────────────────────────

  describe("canonicalizeUrl", () => {
    it("小写 host", () => {
      expect(canonicalizeUrl("https://Example.COM/Path")).toBe("https://example.com/Path")
    })

    it("去除 fragment", () => {
      expect(canonicalizeUrl("https://example.com/page#section")).toBe("https://example.com/page")
    })

    it("排序 query 参数", () => {
      const a = canonicalizeUrl("https://example.com/search?q=test&page=1")
      const b = canonicalizeUrl("https://example.com/search?page=1&q=test")
      expect(a).toBe(b)
    })

    it("去除 trailing slash（非根路径）", () => {
      expect(canonicalizeUrl("https://example.com/page/")).toBe("https://example.com/page")
    })

    it("保留根路径 trailing slash", () => {
      const result = canonicalizeUrl("https://example.com/")
      expect(result).toBe("https://example.com/")
    })

    it("无效 URL 返回原值", () => {
      expect(canonicalizeUrl("not a url")).toBe("not a url")
    })
  })

  // ─── 缓存键生成 ─────────────────────────────────────────────

  describe("generateUrlCacheKey", () => {
    it("相同 URL + accessMode 生成相同 key", () => {
      const key1 = generateUrlCacheKey("ws-1", "https://example.com/page", "public-page")
      const key2 = generateUrlCacheKey("ws-1", "https://example.com/page", "public-page")
      expect(key1).toBe(key2)
    })

    it("不同 workspaceId 生成不同 key", () => {
      const key1 = generateUrlCacheKey("ws-1", "https://example.com/page", "public-page")
      const key2 = generateUrlCacheKey("ws-2", "https://example.com/page", "public-page")
      expect(key1).not.toBe(key2)
    })

    it("不同 accessMode 生成不同 key", () => {
      const key1 = generateUrlCacheKey("ws-1", "https://example.com/page", "public-page")
      const key2 = generateUrlCacheKey("ws-1", "https://example.com/page", "indexed-snippet")
      expect(key1).not.toBe(key2)
    })

    it("URL fragment 差异不改变 key", () => {
      const key1 = generateUrlCacheKey("ws-1", "https://example.com/page#section1", "public-page")
      const key2 = generateUrlCacheKey("ws-1", "https://example.com/page#section2", "public-page")
      expect(key1).toBe(key2)
    })
  })

  describe("generateSearchCacheKey", () => {
    it("相同查询条件生成相同 key", () => {
      const key1 = generateSearchCacheKey("ws-1", "test query", "tavily", 7, ["example.com"])
      const key2 = generateSearchCacheKey("ws-1", "test query", "tavily", 7, ["example.com"])
      expect(key1).toBe(key2)
    })

    it("domainFilters 顺序不同生成相同 key", () => {
      const key1 = generateSearchCacheKey("ws-1", "test", "tavily", 7, ["a.com", "b.com"])
      const key2 = generateSearchCacheKey("ws-1", "test", "tavily", 7, ["b.com", "a.com"])
      expect(key1).toBe(key2)
    })

    it("不同 provider 生成不同 key", () => {
      const key1 = generateSearchCacheKey("ws-1", "test", "tavily", 7)
      const key2 = generateSearchCacheKey("ws-1", "test", "duckduckgo", 7)
      expect(key1).not.toBe(key2)
    })
  })

  // ─── 去重 ───────────────────────────────────────────────────

  describe("dedupByUrl", () => {
    it("相同 URL 去重", () => {
      const items = [
        { url: "https://example.com/page", title: "A" },
        { url: "https://example.com/page", title: "B" },
      ]
      const result = dedupByUrl(items)
      expect(result).toHaveLength(1)
      expect(result[0].title).toBe("A")
    })

    it("canonical URL 去重（fragment/query 顺序）", () => {
      const items = [
        { url: "https://example.com/page?a=1&b=2", title: "A" },
        { url: "https://example.com/page?b=2&a=1", title: "B" },
        { url: "https://example.com/page?a=1&b=2#frag", title: "C" },
      ]
      const result = dedupByUrl(items)
      expect(result).toHaveLength(1)
    })

    it("不同 URL 保留全部", () => {
      const items = [
        { url: "https://example.com/page1", title: "A" },
        { url: "https://example.com/page2", title: "B" },
      ]
      const result = dedupByUrl(items)
      expect(result).toHaveLength(2)
    })
  })

  describe("dedupByContentHash", () => {
    it("相同 contentHash 去重", () => {
      const items = [
        { url: "https://a.com", contentHash: "hash1" },
        { url: "https://b.com", contentHash: "hash1" },
        { url: "https://c.com", contentHash: "hash2" },
      ]
      const result = dedupByContentHash(items)
      expect(result).toHaveLength(2)
    })

    it("无 contentHash 的条目保留", () => {
      const items = [
        { url: "https://a.com" },
        { url: "https://b.com" },
      ]
      const result = dedupByContentHash(items)
      expect(result).toHaveLength(2)
    })
  })

  describe("dedupBySnippetSimilarity", () => {
    it("完全相同 snippet 去重", () => {
      const snippet = "This is a test snippet about artificial intelligence and machine learning"
      const items = [
        { url: "https://a.com", snippet },
        { url: "https://b.com", snippet },
      ]
      const result = dedupBySnippetSimilarity(items)
      expect(result).toHaveLength(1)
    })

    it("不同 snippet 保留全部", () => {
      const items = [
        { url: "https://a.com", snippet: "This is about cooking and recipes" },
        { url: "https://b.com", snippet: "This is about programming and software" },
      ]
      const result = dedupBySnippetSimilarity(items)
      expect(result).toHaveLength(2)
    })

    it("短 snippet（< 20 字符）不去重", () => {
      const items = [
        { url: "https://a.com", snippet: "short" },
        { url: "https://b.com", snippet: "short" },
      ]
      const result = dedupBySnippetSimilarity(items)
      expect(result).toHaveLength(2)
    })
  })

  describe("dedupSearchResults", () => {
    it("综合去重：URL + contentHash + snippet", () => {
      const snippet = "This is a detailed snippet about artificial intelligence research breakthrough"
      const items = [
        { url: "https://example.com/article", contentHash: "h1", snippet },
        { url: "https://example.com/article#section", contentHash: "h1", snippet }, // URL + hash + snippet 全重复
        { url: "https://other.com/article", contentHash: "h2", snippet: "Completely different content about cooking" },
      ]
      const result = dedupSearchResults(items)
      expect(result).toHaveLength(2)
    })
  })
})
