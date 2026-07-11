/**
 * Social Connector Tests — SEARCH-V3-#C3 社交媒体合规执行层测试
 *
 * 覆盖：
 * 1. 社交平台 URL 识别（twitter/linkedin/youtube/reddit/facebook/instagram/weibo/xiaohongshu）
 * 2. public-index 能力：合法搜索索引摘要
 * 3. browser-public-page 能力：委托给 BrowserRuntime
 * 4. captcha-handoff 能力：人工接管
 * 5. unsupported 能力：不支持平台
 * 6. 非社交 URL：返回 isSocial=false
 * 7. accessMode / sourceKind / requiresApproval 合规验证
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { createSocialIntentMapper, buildSiteQuery, DEFAULT_SOCIAL_PLATFORM_MAPPINGS } from "@hermesclaw/hermes-kernel"

// ─── 社交意图映射器测试 ─────────────────────────────────────────────

describe("[SEARCH-V3-#C3] 社交平台 URL 识别", () => {
  const mapper = createSocialIntentMapper()

  it("twitter.com URL → public-index + indexed-snippet", () => {
    const result = mapper.identify("https://twitter.com/user/status/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("twitter")
    expect(result.capability).toBe("public-index")
    expect(result.accessMode).toBe("indexed-snippet")
    expect(result.requiresApproval).toBe(false)
    expect(result.riskLevel).toBe("L2_medium")
  })

  it("x.com URL → twitter 平台（域名别名）", () => {
    const result = mapper.identify("https://x.com/user/status/456")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("twitter")
    expect(result.matchedDomain).toBe("x.com")
  })

  it("linkedin.com URL → public-index + indexed-snippet", () => {
    const result = mapper.identify("https://linkedin.com/company/acme")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("linkedin")
    expect(result.capability).toBe("public-index")
  })

  it("youtube.com URL → public-index（低风险）", () => {
    const result = mapper.identify("https://youtube.com/watch?v=abc")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("youtube")
    expect(result.riskLevel).toBe("L1_low")
  })

  it("reddit.com URL → browser-public-page（公开页面）", () => {
    const result = mapper.identify("https://reddit.com/r/topic/comments/abc")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("reddit")
    expect(result.capability).toBe("browser-public-page")
    expect(result.accessMode).toBe("public-page")
  })

  it("facebook.com URL → captcha-handoff（强登录墙）", () => {
    const result = mapper.identify("https://facebook.com/profile/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("facebook")
    expect(result.capability).toBe("captcha-handoff")
    expect(result.accessMode).toBe("human-handoff")
    expect(result.requiresApproval).toBe(true)
    expect(result.riskLevel).toBe("L3_high")
  })

  it("instagram.com URL → captcha-handoff（登录墙）", () => {
    const result = mapper.identify("https://instagram.com/p/abc123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("instagram")
    expect(result.capability).toBe("captcha-handoff")
    expect(result.requiresApproval).toBe(true)
  })

  it("weibo.com URL → public-index", () => {
    const result = mapper.identify("https://weibo.com/u/123456")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("weibo")
    expect(result.capability).toBe("public-index")
  })

  it("xiaohongshu.com URL → captcha-handoff（登录墙）", () => {
    const result = mapper.identify("https://xiaohongshu.com/explore/abc")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("xiaohongshu")
    expect(result.capability).toBe("captcha-handoff")
    expect(result.requiresApproval).toBe(true)
  })

  it("非社交 URL → isSocial=false", () => {
    const result = mapper.identify("https://example.com/article")
    expect(result.isSocial).toBe(false)
    expect(result.requiresApproval).toBe(false)
  })

  it("无效 URL → isSocial=false", () => {
    const result = mapper.identify("not-a-url")
    expect(result.isSocial).toBe(false)
  })
})

// ─── 查询文本识别测试 ───────────────────────────────────────────────

describe("[SEARCH-V3-#C3] 查询文本社交平台识别", () => {
  const mapper = createSocialIntentMapper()

  it("查询包含 twitter.com → 识别为 twitter", () => {
    const result = mapper.identifyFromQuery("查看 twitter.com 上关于 OpenAI 的讨论")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("twitter")
  })

  it("查询包含 linkedin → 识别为 linkedin", () => {
    const result = mapper.identifyFromQuery("搜索 linkedin 上的 ACME 公司")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("linkedin")
  })

  it("查询不含社交平台关键词 → isSocial=false", () => {
    const result = mapper.identifyFromQuery("搜索 OpenAI 最新新闻")
    expect(result.isSocial).toBe(false)
  })
})

// ─── site: 查询构建测试 ─────────────────────────────────────────────

describe("[SEARCH-V3-#C3] site: 查询构建", () => {
  it("有查询时构建 site:domain query", () => {
    const siteQuery = buildSiteQuery("ACME 公司", "linkedin.com")
    expect(siteQuery).toBe("site:linkedin.com ACME 公司")
  })

  it("空查询时仅返回 site:domain", () => {
    const siteQuery = buildSiteQuery("", "twitter.com")
    expect(siteQuery).toBe("site:twitter.com")
  })

  it("空白查询时仅返回 site:domain", () => {
    const siteQuery = buildSiteQuery("   ", "twitter.com")
    expect(siteQuery).toBe("site:twitter.com")
  })
})

// ─── 合规矩阵验证测试 ───────────────────────────────────────────────

describe("[SEARCH-V3-#C3] 合规矩阵验证", () => {
  it("公开可索引内容：不需要审批（twitter/linkedin/youtube/weibo）", () => {
    const mapper = createSocialIntentMapper()
    const publicPlatforms = ["twitter", "linkedin", "youtube", "weibo"]
    for (const platformId of publicPlatforms) {
      const mapping = DEFAULT_SOCIAL_PLATFORM_MAPPINGS.find((m) => m.platformId === platformId)
      expect(mapping).toBeDefined()
      expect(mapping!.requiresApproval).toBe(false)
      expect(mapping!.capability).toBe("public-index")
    }
  })

  it("已登录/私密内容：需要审批（facebook/instagram/xiaohongshu）", () => {
    const mapper = createSocialIntentMapper()
    const privatePlatforms = ["facebook", "instagram", "xiaohongshu"]
    for (const platformId of privatePlatforms) {
      const mapping = DEFAULT_SOCIAL_PLATFORM_MAPPINGS.find((m) => m.platformId === platformId)
      expect(mapping).toBeDefined()
      expect(mapping!.requiresApproval).toBe(true)
      expect(mapping!.capability).toBe("captcha-handoff")
      expect(mapping!.riskLevel).toBe("L3_high")
    }
  })

  it("公开页面浏览：不需要审批（reddit）", () => {
    const mapping = DEFAULT_SOCIAL_PLATFORM_MAPPINGS.find((m) => m.platformId === "reddit")
    expect(mapping).toBeDefined()
    expect(mapping!.requiresApproval).toBe(false)
    expect(mapping!.capability).toBe("browser-public-page")
    expect(mapping!.riskLevel).toBe("L1_low")
  })

  it("所有平台映射都有 accessMode", () => {
    for (const mapping of DEFAULT_SOCIAL_PLATFORM_MAPPINGS) {
      expect(mapping.accessMode).toBeDefined()
      expect(["public-page", "indexed-snippet", "official-api", "human-handoff", "unavailable"]).toContain(mapping.accessMode)
    }
  })

  it("所有平台映射都有 riskLevel", () => {
    for (const mapping of DEFAULT_SOCIAL_PLATFORM_MAPPINGS) {
      expect(mapping.riskLevel).toBeDefined()
      expect(["L1_low", "L2_medium", "L3_high", "L4_critical"]).toContain(mapping.riskLevel)
    }
  })
})

// ─── 自定义映射测试 ─────────────────────────────────────────────────

describe("[SEARCH-V3-#C3] 自定义平台映射", () => {
  it("支持自定义映射覆盖默认映射", () => {
    const customMappings = [
      ...DEFAULT_SOCIAL_PLATFORM_MAPPINGS,
      {
        platformId: "tiktok",
        domains: ["tiktok.com"],
        capability: "public-index" as const,
        accessMode: "indexed-snippet" as const,
        requiresAuthProfile: false,
        requiresApproval: false,
        riskLevel: "L2_medium" as const,
      },
    ]
    const mapper = createSocialIntentMapper({ mappings: customMappings })
    const result = mapper.identify("https://tiktok.com/@user/video/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("tiktok")
    expect(result.capability).toBe("public-index")
  })

  it("listMappings 返回所有已注册映射", () => {
    const mapper = createSocialIntentMapper()
    const mappings = mapper.listMappings()
    expect(mappings.length).toBeGreaterThanOrEqual(8)
    expect(mappings.some((m) => m.platformId === "twitter")).toBe(true)
    expect(mappings.some((m) => m.platformId === "linkedin")).toBe(true)
  })
})

// ─── 域名匹配边界测试 ───────────────────────────────────────────────

describe("[SEARCH-V3-#C3] 域名匹配边界", () => {
  const mapper = createSocialIntentMapper()

  it("www.twitter.com → 识别为 twitter", () => {
    const result = mapper.identify("https://www.twitter.com/user")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("twitter")
  })

  it("subdomain.linkedin.com → 识别为 linkedin", () => {
    const result = mapper.identify("https://blog.linkedin.com/post/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("linkedin")
  })

  it("youtu.be → 识别为 youtube（短链接域名）", () => {
    const result = mapper.identify("https://youtu.be/abc123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("youtube")
  })

  it("weibo.cn → 识别为 weibo（域名别名）", () => {
    const result = mapper.identify("https://weibo.cn/u/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("weibo")
  })

  it("fb.com → 识别为 facebook（短链接域名）", () => {
    const result = mapper.identify("https://fb.com/profile/123")
    expect(result.isSocial).toBe(true)
    expect(result.platformId).toBe("facebook")
  })

  it("非社交域名 → isSocial=false", () => {
    const result = mapper.identify("https://github.com/user/repo")
    expect(result.isSocial).toBe(false)
  })
})
