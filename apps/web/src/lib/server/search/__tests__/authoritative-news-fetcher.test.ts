import { describe, it, expect } from "vitest"
import { isAuthorityDomain } from "../authoritative-news-fetcher"
import { parseBingRss } from "../multi-search-engine"

// Google News RSS 的标准 item 结构（与 Bing RSS 同源，供 parseBingRss 解析）
const GOOGLE_NEWS_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:news="http://news.google.com/ns">
<channel>
  <item>
    <title>CATL to expand battery output in 2026</title>
    <link>https://www.reuters.com/business/catl-expand</link>
    <description>&lt;b&gt;Reuters&lt;/b&gt; - Chinese battery giant CATL said it will expand output next year.</description>
    <pubDate>Fri, 29 Aug 2026 10:00:00 GMT</pubDate>
    <source url="https://www.reuters.com">Reuters</source>
  </item>
  <item>
    <title>China battery market concentration rises</title>
    <link>https://www.bloomberg.com/news/articles/china-battery</link>
    <description>&lt;b&gt;Bloomberg&lt;/b&gt; - China's battery market concentration rose in 2026.</description>
    <pubDate>Thu, 28 Aug 2026 08:30:00 GMT</pubDate>
    <source url="https://www.bloomberg.com">Bloomberg</source>
  </item>
</channel>
</rss>`

describe("parseBingRss（权威媒体 RSS 复用）", () => {
  it("解析 Google News RSS 的 item（title/link/description）", () => {
    const items = parseBingRss(GOOGLE_NEWS_RSS)
    expect(items.length).toBe(2)
    expect(items[0].title).toContain("CATL")
    expect(items[0].link).toContain("reuters.com")
    expect(items[0].snippet).toContain("Reuters")
  })

  it("解析结果带 pubDate 前缀（即时性标记）", () => {
    const items = parseBingRss(GOOGLE_NEWS_RSS)
    expect(items[0].snippet).toContain("2026")
  })

  it("空/非 RSS 返回空数组", () => {
    expect(parseBingRss("<html>not rss</html>")).toEqual([])
    expect(parseBingRss("")).toEqual([])
  })
})

describe("isAuthorityDomain（权威域名判定）", () => {
  it("精确匹配权威媒体域名", () => {
    expect(isAuthorityDomain("https://www.reuters.com/business")).toBe(true)
    expect(isAuthorityDomain("https://www.bloomberg.com/news")).toBe(true)
  })

  it("子域名匹配", () => {
    expect(isAuthorityDomain("https://finance.reuters.com/x")).toBe(true)
  })

  it("非权威域名 false", () => {
    expect(isAuthorityDomain("https://example.com")).toBe(false)
    expect(isAuthorityDomain("https://www.baidu.com")).toBe(false)
  })
})
