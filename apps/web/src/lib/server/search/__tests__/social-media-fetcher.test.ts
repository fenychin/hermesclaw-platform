/**
 * Social Media Fetcher Tests — Phase 1 专项测试
 *
 * 覆盖 7 个社交平台抓取器的解析逻辑：
 * 1. Reddit JSON API 解析
 * 2. Nitter (Twitter/X) HTML 解析
 * 3. 微博 m.weibo.cn JSON API 解析
 * 4. 知乎 HTML 解析
 * 5. 搜狗微信公众号 HTML 解析
 * 6. B站 JSON API 解析
 * 7. 小红书 HTML/SSR 解析
 *
 * 还覆盖：
 * - 多平台并行抓取主入口 fetchSocialMediaEvidence
 * - 单平台失败降级（不阻断整体）
 * - 社交证据格式转换 socialEvidenceToSearchResult
 * - 合规边界（最多 maxResults 条）
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

// ─── mock fetchWithCurl（所有平台抓取器的底层依赖）──────────────────────
const mockFetchWithCurl = vi.fn<(url: string) => Promise<string>>()

vi.mock("@/lib/server/connectors/github-connector", () => ({
  fetchWithCurl: (url: string) => mockFetchWithCurl(url),
}))

// mock 审计日志（避免实际写入数据库）
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

import {
  fetchSocialMediaEvidence,
  socialEvidenceToSearchResult,
  type SocialMediaEvidence,
} from "../social-media-fetcher"

// ─── Mock 数据样本 ─────────────────────────────────────────────────────

const REDDIT_JSON = JSON.stringify({
  data: {
    children: [
      {
        data: {
          title: "BYD overtakes Tesla in EV sales",
          permalink: "/r/electricvehicles/comments/abc123/byd_overtakes_tesla/",
          selftext: "According to Q4 2024 data, BYD sold more EVs than Tesla",
          author: "ev_enthusiast",
          ups: 1234,
          num_comments: 89,
          created_utc: 1700000000,
        },
      },
      {
        data: {
          title: "Tesla Q4 earnings call summary",
          permalink: "/r/stocks/comments/def456/tesla_q4_earnings/",
          selftext: "",
          author: "stock_analyst",
          ups: 567,
          num_comments: 42,
          created_utc: 1700100000,
        },
      },
    ],
  },
})

const NITTER_HTML = `
<div class="timeline-item">
  <a class="username" href="/evnews">@EVNews</a>
  <a href="/evnews/status/1234567890">link</a>
  <div class="tweet-content">Breaking: BYD sales hit record high in Q4 2024</div>
  <span class="tweet-date"><a href="/evnews/status/1234567890">Dec 25, 2024</a></span>
  <div class="icon-heart"><span>500</span></div>
  <div class="icon-retweet"><span>120</span></div>
  <div class="icon-comment"><span>45</span></div>
</div>
<div class="timeline-item">
  <a class="username" href="/techanalyst">@TechAnalyst</a>
  <a href="/techanalyst/status/9876543210">link</a>
  <div class="tweet-content">Tesla market share analysis thread</div>
  <span class="tweet-date"><a href="/techanalyst/status/9876543210">Dec 24, 2024</a></span>
  <div class="icon-heart"><span>300</span></div>
</div>
`

const WEIBO_JSON = JSON.stringify({
  data: {
    cards: [
      {
        card_type: 9,
        mblog: {
          id: "M1234567890",
          text: "比亚迪 2024 年销量突破 400 万辆，超越特斯拉成为全球新能源销冠",
          created_at: "Mon Dec 25 12:00:00 +0800 2024",
          user: { screen_name: "汽车观察家" },
          reposts_count: 234,
          comments_count: 56,
          attitudes_count: 789,
        },
      },
      {
        card_type: 10, // 非 mblog 类型，应被跳过
      },
    ],
  },
})

const ZHIHU_HTML = `
<div class="SearchResult-Card">
  <a class="ContentLink" href="//www.zhihu.com/question/123456/answer/789012">如何评价比亚迪 2024 年销量表现？</a>
  <div class="AuthorInfo-name"><span>汽车行业从业者</span></div>
  <div class="VoteButton">赞同 1234</div>
  <div class="RichText">比亚迪在 2024 年的表现非常亮眼...</div>
</div>
<div class="SearchResult-Card">
  <a class="ContentLink" href="//www.zhihu.com/question/345678/answer/901234">特斯拉 vs 比亚迪技术对比</a>
  <div class="RichText">从电池技术、智能驾驶、制造工艺三方面对比...</div>
</div>
`

const WECHAT_HTML = `
<ul class="news-box">
  <li>
    <a href="//mp.weixin.qq.com/s/abc123">比亚迪 2024 年财报深度解读</a>
    <span class="account">财经观察</span>
    <p class="txt-info">本文从营收、利润、现金流三个维度分析比亚迪最新财报</p>
    <span class="s2">2024-12-25</span>
  </li>
  <li>
    <a href="//mp.weixin.qq.com/s/def456">新能源汽车行业 2025 展望</a>
    <span class="account">行业研究院</span>
    <p class="txt-info">2025 年新能源汽车市场将进入存量竞争阶段</p>
    <span class="s2">2024-12-24</span>
  </li>
</ul>
`

const BILIBILI_JSON = JSON.stringify({
  data: {
    result: [
      {
        bvid: "BV1abc1234",
        title: "比亚迪 vs 特斯拉全面对比测试",
        description: "50分钟深度对比两款新能源汽车",
        author: "汽车评测频道",
        video_review: 1200,
        review: 234,
        pubdate: 1700000000,
      },
      {
        bvid: "BV2def5678",
        title: "2024 新能源汽车销量排行榜",
        description: "年度销量数据汇总",
        author: "数据君",
        video_review: 800,
        review: 100,
        pubdate: 1700100000,
      },
    ],
  },
})

const XIAOHONGSHU_HTML = `
<script>window.__INITIAL_STATE__ = {
  "searchResult": {
    "resultList": [
      {
        "id": "abc123def456",
        "title": "比亚迪汉真实用车体验",
        "desc": "开了 3 个月比亚迪汉，分享真实感受",
        "user": { "nickname": "车主小李" },
        "interactInfo": { "likedCount": "1234" }
      },
      {
        "id": "ghi789jkl012",
        "title": "特斯拉 Model 3 vs 比亚迪海豹",
        "desc": "两款车型的深度对比",
        "user": { "nickname": "新能源达人" },
        "interactInfo": { "likedCount": "567" }
      }
    ]
  }
}</script>
`

// ─── 测试用例 ─────────────────────────────────────────────────────────

describe("[Phase 1] Social Media Fetcher — 7 平台抓取器", () => {
  beforeEach(() => {
    mockFetchWithCurl.mockReset()
  })

  // ─── 1. Reddit ────────────────────────────────────────────────────
  describe("Reddit JSON API", () => {
    it("正确解析 Reddit JSON 并提取帖子信息", async () => {
      mockFetchWithCurl.mockResolvedValue(REDDIT_JSON)
      const result = await fetchSocialMediaEvidence("BYD Tesla EV sales", {
        enabledPlatforms: ["reddit"],
        maxResultsPerPlatform: 5,
      })
      const redditEvidence = result.evidence.filter((e) => e.platform === "reddit")
      expect(redditEvidence).toHaveLength(2)
      expect(redditEvidence[0].title).toContain("BYD")
      expect(redditEvidence[0].url).toMatch(/^https:\/\/www\.reddit\.com\//)
      expect(redditEvidence[0].author).toBe("ev_enthusiast")
      expect(redditEvidence[0].engagement?.likes).toBe(1234)
      expect(redditEvidence[0].engagement?.comments).toBe(89)
      expect(redditEvidence[0].publishedAt).toBeDefined()
      expect(redditEvidence[0].source).toBe("social-media-native")
    })

    it("Reddit JSON 解析失败时抛出错误", async () => {
      mockFetchWithCurl.mockResolvedValue("not valid json {{{")
      const result = await fetchSocialMediaEvidence("test", {
        enabledPlatforms: ["reddit"],
      })
      const redditStat = result.stats.find((s) => s.platform === "reddit")
      expect(redditStat?.success).toBe(false)
      expect(redditStat?.error).toContain("JSON 解析失败")
    })

    it("Reddit 空结果时返回空数组", async () => {
      mockFetchWithCurl.mockResolvedValue(JSON.stringify({ data: { children: [] } }))
      const result = await fetchSocialMediaEvidence("nonexistent", {
        enabledPlatforms: ["reddit"],
      })
      expect(result.evidence).toHaveLength(0)
      expect(result.stats[0].success).toBe(true)
      expect(result.stats[0].evidenceCount).toBe(0)
    })
  })

  // ─── 2. Twitter/X (Nitter) ────────────────────────────────────────
  describe("Nitter (Twitter/X) HTML", () => {
    it("正确解析 Nitter HTML 并提取推文信息", async () => {
      mockFetchWithCurl.mockResolvedValue(NITTER_HTML)
      const result = await fetchSocialMediaEvidence("BYD Tesla", {
        enabledPlatforms: ["twitter"],
        maxResultsPerPlatform: 5,
      })
      const twitterEvidence = result.evidence.filter((e) => e.platform === "twitter")
      expect(twitterEvidence).toHaveLength(2)
      expect(twitterEvidence[0].title).toContain("BYD")
      expect(twitterEvidence[0].url).toMatch(/^https:\/\/twitter\.com\//)
      expect(twitterEvidence[0].author).toBe("EVNews")
      expect(twitterEvidence[0].engagement?.likes).toBe(500)
      expect(twitterEvidence[0].engagement?.shares).toBe(120)
      expect(twitterEvidence[0].engagement?.comments).toBe(45)
      expect(twitterEvidence[0].publishedAt).toContain("Dec")
    })

    it("Nitter 所有镜像失败时返回空数组", async () => {
      mockFetchWithCurl.mockRejectedValue(new Error("connection refused"))
      const result = await fetchSocialMediaEvidence("test", {
        enabledPlatforms: ["twitter"],
      })
      const twitterStat = result.stats.find((s) => s.platform === "twitter")
      // Nitter 内部 catch 了错误返回空数组，所以 success=true 但 evidenceCount=0
      expect(twitterStat?.evidenceCount).toBe(0)
    })
  })

  // ─── 3. 微博 ──────────────────────────────────────────────────────
  describe("微博 m.weibo.cn JSON API", () => {
    it("正确解析微博 JSON 并提取微博信息", async () => {
      mockFetchWithCurl.mockResolvedValue(WEIBO_JSON)
      const result = await fetchSocialMediaEvidence("比亚迪 销量", {
        enabledPlatforms: ["weibo"],
        maxResultsPerPlatform: 5,
      })
      const weiboEvidence = result.evidence.filter((e) => e.platform === "weibo")
      expect(weiboEvidence).toHaveLength(1) // card_type=10 应被跳过
      expect(weiboEvidence[0].title).toContain("比亚迪")
      expect(weiboEvidence[0].url).toMatch(/^https:\/\/m\.weibo\.cn\/detail\//)
      expect(weiboEvidence[0].author).toBe("汽车观察家")
      expect(weiboEvidence[0].engagement?.likes).toBe(789)
      expect(weiboEvidence[0].engagement?.shares).toBe(234)
      expect(weiboEvidence[0].engagement?.comments).toBe(56)
      expect(weiboEvidence[0].publishedAt).toContain("Dec")
    })

    it("微博 card_type 非 9 时被跳过", async () => {
      mockFetchWithCurl.mockResolvedValue(JSON.stringify({
        data: {
          cards: [
            { card_type: 10 },
            { card_type: 11 },
            { card_type: 9, mblog: { id: "M123", text: "valid", user: {} } },
          ],
        },
      }))
      const result = await fetchSocialMediaEvidence("test", {
        enabledPlatforms: ["weibo"],
      })
      expect(result.evidence).toHaveLength(1)
      expect(result.evidence[0].title).toBe("valid")
    })
  })

  // ─── 4. 知乎 ──────────────────────────────────────────────────────
  describe("知乎 HTML", () => {
    it("正确解析知乎 HTML 并提取问答信息", async () => {
      mockFetchWithCurl.mockResolvedValue(ZHIHU_HTML)
      const result = await fetchSocialMediaEvidence("比亚迪 销量", {
        enabledPlatforms: ["zhihu"],
        maxResultsPerPlatform: 5,
      })
      const zhihuEvidence = result.evidence.filter((e) => e.platform === "zhihu")
      expect(zhihuEvidence).toHaveLength(2)
      expect(zhihuEvidence[0].title).toContain("比亚迪")
      expect(zhihuEvidence[0].url).toMatch(/^https:\/\/www\.zhihu\.com\/question\//)
      expect(zhihuEvidence[0].author).toBe("汽车行业从业者")
      expect(zhihuEvidence[0].snippet).toContain("比亚迪")
    })
  })

  // ─── 5. 搜狗微信公众号 ────────────────────────────────────────────
  describe("搜狗微信公众号 HTML", () => {
    it("正确解析搜狗微信 HTML 并提取文章信息", async () => {
      mockFetchWithCurl.mockResolvedValue(WECHAT_HTML)
      const result = await fetchSocialMediaEvidence("比亚迪 财报", {
        enabledPlatforms: ["wechat"],
        maxResultsPerPlatform: 5,
      })
      const wechatEvidence = result.evidence.filter((e) => e.platform === "wechat")
      expect(wechatEvidence).toHaveLength(2)
      expect(wechatEvidence[0].title).toContain("比亚迪")
      expect(wechatEvidence[0].url).toMatch(/^https:\/\/mp\.weixin\.qq\.com\//)
      expect(wechatEvidence[0].author).toBe("财经观察")
      expect(wechatEvidence[0].publishedAt).toContain("2024")
    })
  })

  // ─── 6. B站 ───────────────────────────────────────────────────────
  describe("B站 JSON API", () => {
    it("正确解析 B站 JSON 并提取视频信息", async () => {
      mockFetchWithCurl.mockResolvedValue(BILIBILI_JSON)
      const result = await fetchSocialMediaEvidence("比亚迪 特斯拉", {
        enabledPlatforms: ["bilibili"],
        maxResultsPerPlatform: 5,
      })
      const bilibiliEvidence = result.evidence.filter((e) => e.platform === "bilibili")
      expect(bilibiliEvidence).toHaveLength(2)
      expect(bilibiliEvidence[0].title).toContain("比亚迪")
      expect(bilibiliEvidence[0].url).toMatch(/^https:\/\/www\.bilibili\.com\/video\/BV/)
      expect(bilibiliEvidence[0].author).toBe("汽车评测频道")
      expect(bilibiliEvidence[0].engagement?.likes).toBe(1200)
      expect(bilibiliEvidence[0].engagement?.comments).toBe(234)
      expect(bilibiliEvidence[0].publishedAt).toBeDefined()
    })
  })

  // ─── 7. 小红书 ────────────────────────────────────────────────────
  describe("小红书 HTML/SSR", () => {
    it("正确解析小红书 SSR JSON 数据", async () => {
      mockFetchWithCurl.mockResolvedValue(XIAOHONGSHU_HTML)
      const result = await fetchSocialMediaEvidence("比亚迪", {
        enabledPlatforms: ["xiaohongshu"],
        maxResultsPerPlatform: 5,
      })
      const xhsEvidence = result.evidence.filter((e) => e.platform === "xiaohongshu")
      expect(xhsEvidence).toHaveLength(2)
      expect(xhsEvidence[0].title).toContain("比亚迪")
      expect(xhsEvidence[0].url).toMatch(/^https:\/\/www\.xiaohongshu\.com\/explore\//)
      expect(xhsEvidence[0].author).toBe("车主小李")
      expect(xhsEvidence[0].engagement?.likes).toBe(1234)
    })

    it("小红书 SSR JSON 失败时降级到 HTML 解析", async () => {
      const htmlOnly = `
      <a class="cover" href="/explore/abc123def"><div class="title">测试笔记</div></a>
      `
      mockFetchWithCurl.mockResolvedValue(htmlOnly)
      const result = await fetchSocialMediaEvidence("test", {
        enabledPlatforms: ["xiaohongshu"],
      })
      expect(result.evidence).toHaveLength(1)
      expect(result.evidence[0].title).toBe("测试笔记")
      expect(result.evidence[0].url).toContain("/explore/abc123def")
    })
  })
})

// ─── 多平台并行 + 降级测试 ─────────────────────────────────────────────

describe("[Phase 1] 多平台并行抓取主入口", () => {
  beforeEach(() => {
    mockFetchWithCurl.mockReset()
  })

  it("并行调用所有 8 个平台并返回合并结果", async () => {
    mockFetchWithCurl.mockImplementation((url: string) => {
      if (url.includes("reddit.com")) return Promise.resolve(REDDIT_JSON)
      if (url.includes("nitter.net")) return Promise.resolve(NITTER_HTML)
      if (url.includes("m.weibo.cn")) return Promise.resolve(WEIBO_JSON)
      if (url.includes("zhihu.com")) return Promise.resolve(ZHIHU_HTML)
      if (url.includes("weixin.sogou.com")) return Promise.resolve(WECHAT_HTML)
      if (url.includes("bilibili.com")) return Promise.resolve(BILIBILI_JSON)
      if (url.includes("xiaohongshu.com")) return Promise.resolve(XIAOHONGSHU_HTML)
      return Promise.reject(new Error(`unexpected url: ${url}`))
    })

    const result = await fetchSocialMediaEvidence("比亚迪 销量")

    expect(result.stats).toHaveLength(8)
    expect(result.evidence.length).toBeGreaterThan(0)

    // 验证所有平台都被调用
    const platforms = result.stats.map((s) => s.platform)
    expect(platforms).toContain("reddit")
    expect(platforms).toContain("twitter")
    expect(platforms).toContain("weibo")
    expect(platforms).toContain("zhihu")
    expect(platforms).toContain("wechat")
    expect(platforms).toContain("bilibili")
    expect(platforms).toContain("xiaohongshu")
    expect(platforms).toContain("youtube")
  })

  it("单平台失败不阻断整体流程", async () => {
    mockFetchWithCurl.mockImplementation((url: string) => {
      if (url.includes("reddit.com")) return Promise.reject(new Error("network error"))
      if (url.includes("nitter.net")) return Promise.reject(new Error("connection refused"))
      if (url.includes("m.weibo.cn")) return Promise.resolve(WEIBO_JSON)
      return Promise.resolve("{}") // 其他平台返回空 JSON
    })

    const result = await fetchSocialMediaEvidence("test")

    expect(result.stats).toHaveLength(8)
    const redditStat = result.stats.find((s) => s.platform === "reddit")
    expect(redditStat?.success).toBe(false)
    expect(redditStat?.error).toContain("network error")

    const twitterStat = result.stats.find((s) => s.platform === "twitter")
    // Nitter 内部 catch，返回空数组，success=true 但 evidenceCount=0
    expect(twitterStat?.evidenceCount).toBe(0)

    // 微博应该成功
    const weiboStat = result.stats.find((s) => s.platform === "weibo")
    expect(weiboStat?.success).toBe(true)
    expect(weiboStat?.evidenceCount).toBeGreaterThan(0)
  })

  it("enabledPlatforms 限制只调用指定平台", async () => {
    mockFetchWithCurl.mockResolvedValue(REDDIT_JSON)

    const result = await fetchSocialMediaEvidence("test", {
      enabledPlatforms: ["reddit"],
    })

    expect(result.stats).toHaveLength(1)
    expect(result.stats[0].platform).toBe("reddit")
    expect(mockFetchWithCurl).toHaveBeenCalledTimes(1)
  })

  it("maxResultsPerPlatform 限制单平台返回数", async () => {
    const manyItems = JSON.stringify({
      data: {
        children: Array.from({ length: 25 }, (_, i) => ({
          data: {
            title: `Post ${i}`,
            permalink: `/r/test/${i}`,
            selftext: "",
            author: "user",
            ups: 0,
            num_comments: 0,
            created_utc: 1700000000,
          },
        })),
      },
    })
    mockFetchWithCurl.mockResolvedValue(manyItems)

    const result = await fetchSocialMediaEvidence("test", {
      enabledPlatforms: ["reddit"],
      maxResultsPerPlatform: 5,
    })

    expect(result.evidence).toHaveLength(5)
  })
})

// ─── 社交证据格式转换测试 ─────────────────────────────────────────────

describe("[Phase 1] socialEvidenceToSearchResult 格式转换", () => {
  it("正确转换社交证据为搜索引擎结果格式", () => {
    const evidence: SocialMediaEvidence[] = [
      {
        platform: "reddit",
        title: "Test Post",
        url: "https://reddit.com/r/test/123",
        snippet: "Test content",
        author: "user",
        source: "social-media-native",
      },
      {
        platform: "weibo",
        title: "测试微博",
        url: "https://m.weibo.cn/detail/M123",
        snippet: "微博内容",
        source: "social-media-native",
      },
    ]

    const results = socialEvidenceToSearchResult(evidence)
    expect(results).toHaveLength(2)
    expect(results[0].title).toBe("[REDDIT] Test Post")
    expect(results[0].source).toBe("social-media-reddit")
    expect(results[1].title).toBe("[WEIBO] 测试微博")
    expect(results[1].source).toBe("social-media-weibo")
  })

  it("空数组输入返回空数组", () => {
    const results = socialEvidenceToSearchResult([])
    expect(results).toHaveLength(0)
  })
})
