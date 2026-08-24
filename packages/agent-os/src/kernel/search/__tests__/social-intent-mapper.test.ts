/**
 * social-intent-mapper.ts 测试（SEARCH-V3-#C3）
 *
 * 覆盖：
 * - 8 个社交平台 URL 识别
 * - 公开内容 → public-index，私密内容 → captcha-handoff
 * - 查询文本中的平台关键词识别
 * - buildSiteQuery 生成合法 site: 查询
 * - [长期红线] 合规策略：不自动抓取私密内容
 */
import { describe, it, expect } from "vitest"
import {
  createSocialIntentMapper,
  buildSiteQuery,
  DEFAULT_SOCIAL_PLATFORM_MAPPINGS,
} from "../social-intent-mapper"

describe("social-intent-mapper URL 识别（SEARCH-V3-#C3）", () => {
  const mapper = createSocialIntentMapper()

  it("twitter.com / x.com → public-index", () => {
    const r1 = mapper.identify("https://twitter.com/elonmusk")
    expect(r1.isSocial).toBe(true)
    expect(r1.platformId).toBe("twitter")
    expect(r1.capability).toBe("public-index")
    expect(r1.accessMode).toBe("indexed-snippet")
    expect(r1.requiresApproval).toBe(false)

    const r2 = mapper.identify("https://x.com/elonmusk")
    expect(r2.platformId).toBe("twitter")
  })

  it("linkedin.com → public-index", () => {
    const r = mapper.identify("https://linkedin.com/company/acme")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("linkedin")
    expect(r.capability).toBe("public-index")
  })

  it("youtube.com → public-index（低风险）", () => {
    const r = mapper.identify("https://youtube.com/watch?v=abc")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("youtube")
    expect(r.riskLevel).toBe("L1_low")
  })

  it("reddit.com → browser-public-page", () => {
    const r = mapper.identify("https://reddit.com/r/programming")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("reddit")
    expect(r.capability).toBe("browser-public-page")
    expect(r.accessMode).toBe("public-page")
  })

  it("[长期红线] facebook.com → captcha-handoff（不自动抓取私密内容）", () => {
    const r = mapper.identify("https://facebook.com/profile/123")
    expect(r.isSocial).toBe(true)
    expect(r.capability).toBe("captcha-handoff")
    expect(r.accessMode).toBe("human-handoff")
    expect(r.requiresAuthProfile).toBe(true)
    expect(r.requiresApproval).toBe(true)
    expect(r.riskLevel).toBe("L3_high")
  })

  it("[长期红线] instagram.com → captcha-handoff（不自动抓取私密内容）", () => {
    const r = mapper.identify("https://instagram.com/p/abc")
    expect(r.capability).toBe("captcha-handoff")
    expect(r.requiresApproval).toBe(true)
  })

  it("[长期红线] xiaohongshu.com → captcha-handoff", () => {
    const r = mapper.identify("https://xiaohongshu.com/explore/abc")
    expect(r.capability).toBe("captcha-handoff")
    expect(r.requiresApproval).toBe(true)
  })

  it("weibo.com → public-index", () => {
    const r = mapper.identify("https://weibo.com/u/123")
    expect(r.platformId).toBe("weibo")
    expect(r.capability).toBe("public-index")
  })

  it("非社交 URL → isSocial=false", () => {
    const r = mapper.identify("https://example.com/article")
    expect(r.isSocial).toBe(false)
    expect(r.requiresApproval).toBe(false)
  })

  it("无效 URL → isSocial=false", () => {
    const r = mapper.identify("not-a-url")
    expect(r.isSocial).toBe(false)
  })

  it("www. 前缀正确剥离", () => {
    const r = mapper.identify("https://www.twitter.com/test")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("twitter")
  })
})

describe("social-intent-mapper 查询文本识别", () => {
  const mapper = createSocialIntentMapper()

  it("查询包含 linkedin.com 域名 → 识别", () => {
    const r = mapper.identifyFromQuery("帮我查 linkedin.com 上 ACME 公司的信息")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("linkedin")
  })

  it("查询包含平台 ID 关键词 → 识别", () => {
    const r = mapper.identifyFromQuery("查一下 twitter 上关于 AI 的讨论")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("twitter")
  })

  it("无社交关键词 → isSocial=false", () => {
    const r = mapper.identifyFromQuery("ACME 公司官网")
    expect(r.isSocial).toBe(false)
  })
})

describe("buildSiteQuery", () => {
  it("生成 site: 查询", () => {
    expect(buildSiteQuery("ACME 公司", "linkedin.com")).toBe("site:linkedin.com ACME 公司")
  })
  it("空 query 时仅返回 site:domain", () => {
    expect(buildSiteQuery("", "twitter.com")).toBe("site:twitter.com")
  })
  it("带空白的 query 正确 trim", () => {
    expect(buildSiteQuery("  AI 趋势  ", "youtube.com")).toBe("site:youtube.com AI 趋势")
  })
})

describe("listMappings", () => {
  it("返回所有默认映射（8 个平台）", () => {
    const mapper = createSocialIntentMapper()
    const mappings = mapper.listMappings()
    expect(mappings).toHaveLength(DEFAULT_SOCIAL_PLATFORM_MAPPINGS.length)
    expect(mappings.some((m) => m.platformId === "twitter")).toBe(true)
    expect(mappings.some((m) => m.platformId === "linkedin")).toBe(true)
    expect(mappings.some((m) => m.platformId === "youtube")).toBe(true)
    expect(mappings.some((m) => m.platformId === "reddit")).toBe(true)
    expect(mappings.some((m) => m.platformId === "facebook")).toBe(true)
    expect(mappings.some((m) => m.platformId === "instagram")).toBe(true)
    expect(mappings.some((m) => m.platformId === "weibo")).toBe(true)
    expect(mappings.some((m) => m.platformId === "xiaohongshu")).toBe(true)
  })
})

describe("自定义映射覆盖", () => {
  it("Industry Pack 可注入自定义映射", () => {
    const customMapper = createSocialIntentMapper({
      mappings: [
        {
          platformId: "custom",
          domains: ["custom.social"],
          capability: "official-api",
          accessMode: "official-api",
          requiresAuthProfile: true,
          requiresApproval: true,
          riskLevel: "L3_high",
        },
      ],
    })
    const r = customMapper.identify("https://custom.social/user/1")
    expect(r.isSocial).toBe(true)
    expect(r.platformId).toBe("custom")
    expect(r.capability).toBe("official-api")

    // 默认 twitter 映射不再生效
    const r2 = customMapper.identify("https://twitter.com/test")
    expect(r2.isSocial).toBe(false)
  })
})
