/**
 * CC-6 契约测试 —— IP 脚本 + 分镜生成 + 禁用主张检查
 *
 * 覆盖（ORRIX CC-6）：
 *   1. 命中禁用主张即阻断
 *   2. 分镜 6-8 镜 + 每镜 Prompt/时长/产品图引用
 *   3. 事实主张挂 evidenceRef citation
 *   4. 平台变体 + CTA
 */
import { describe, it, expect } from "vitest"
import {
  checkProhibitedClaims,
  generateIpScript,
  validateReferenceLicense,
  buildReferenceAnalysis,
  computeOriginalityCheck,
  checkVoiceConsent,
  checkVoiceQuality,
  checkBudget,
  resolveShotFailure,
  computeMasterDuration,
  buildFfmpegParams,
  checkDistributionMode,
  summarizePerformance,
  evaluateAgainstBaseline,
  suggestNextTopic,
  detectDegradation,
  parseCount,
  parseVideoIdFromUrl,
  computeTrendScore,
  normalizeHotReference,
} from "@foreign-trade/growth-content"

describe("禁用主张检查（CC-6）", () => {
  it("命中禁用主张即阻断", () => {
    const r = checkProhibitedClaims("我们的方案绝对能帮你")
    expect(r.blocked).toBe(true)
    expect(r.matched).toContain("绝对")
  })

  it("未命中时放行", () => {
    expect(checkProhibitedClaims("这是一个客观的产品介绍").blocked).toBe(false)
  })
})

describe("IP 脚本与分镜（CC-6）", () => {
  const input = {
    personaName: "老板 IP",
    personaType: "founder",
    styleTags: ["反常识钩子"],
    hookTypes: ["反常识开场", "数据冲击"],
    productAssets: ["asset-1", "asset-2"],
    evidenceRefs: ["evt-1", "evt-2"],
  }

  it("分镜 6-8 镜，每镜含 Prompt/时长/产品图引用", () => {
    const r = generateIpScript(input)
    expect(r.storyboard.length).toBeGreaterThanOrEqual(6)
    expect(r.storyboard.length).toBeLessThanOrEqual(8)
    for (const shot of r.storyboard) {
      expect(shot.prompt.length).toBeGreaterThan(0)
      expect(shot.durationSec).toBeGreaterThan(0)
      expect(shot.productAssetId).toBeDefined()
    }
  })

  it("事实主张挂 evidenceRef citation", () => {
    const r = generateIpScript(input)
    expect(r.citations).toEqual(["[1]", "[2]"])
    expect(r.script.lines.some((l) => l.text.includes("["))).toBe(true)
  })

  it("输出平台变体 + CTA", () => {
    const r = generateIpScript(input)
    expect(r.script.platformVariants).toContain("TIKTOK")
    expect(r.script.cta.length).toBeGreaterThan(0)
  })

  it("台词带情绪/停顿标注", () => {
    const r = generateIpScript(input)
    expect(r.script.lines.every((l) => "emotion" in l && "pause" in l)).toBe(true)
  })
})

describe("参考视频反拆（CC-8）", () => {
  it("licenseNote 缺失即拒绝", () => {
    expect(validateReferenceLicense("").ok).toBe(false)
    expect(validateReferenceLicense("   ").ok).toBe(false)
  })

  it("licenseNote 提供即放行", () => {
    expect(validateReferenceLicense("用于结构学习，已获授权").ok).toBe(true)
  })

  const deconstruct = {
    hookTypes: ["反常识开场", "数据冲击"],
    shotRhythm: [1.2, 0.8, 1.5, 0.9],
    subtitleStyle: "黄字白边",
    bgmEmotion: "紧凑",
    ctaPattern: "评论区扣字",
    coverElements: ["大字标题", "人物特写"],
    transcript: [{ start: 0, end: 2.5, text: "开场钩子" }],
  }

  it("buildReferenceAnalysis 输出六维 + originalityCheck", () => {
    const r = buildReferenceAnalysis({ ...deconstruct, sourceUrl: "https://example.com/v", licenseNote: "授权" })
    expect(r.hookTypes).toHaveLength(2)
    expect(r.coverElements).toContain("大字标题")
    expect(r.originalityCheck).toBe(true)
  })

  it("originalityCheck：transcript 为空则 false（无法反拆）", () => {
    expect(computeOriginalityCheck({ ...deconstruct, transcript: [] })).toBe(false)
  })

  it("版权红线：只抽结构不逐字复刻（不内联原台词）", () => {
    const r = buildReferenceAnalysis({ ...deconstruct, licenseNote: "授权" })
    // 仅存结构维度的短摘要，不存在逐字长文复刻
    expect(r.transcript.every((t) => t.text.length < 50)).toBe(true)
  })
})

describe("声音克隆 consent/质量门禁（CC-9）", () => {
  it("consentRef 缺失 → 降级 TTS", () => {
    const r = checkVoiceConsent({ consentRef: null, licenseStatus: "verified" })
    expect(r.authorized).toBe(false)
    expect(r.degradeToTts).toBe(true)
  })

  it("licenseStatus 未验证 → 降级 TTS", () => {
    const r = checkVoiceConsent({ consentRef: "consent-1", licenseStatus: "unverified" })
    expect(r.authorized).toBe(false)
    expect(r.degradeToTts).toBe(true)
  })

  it("consentRef + verified → 授权放行", () => {
    const r = checkVoiceConsent({ consentRef: "consent-1", licenseStatus: "verified" })
    expect(r.authorized).toBe(true)
    expect(r.degradeToTts).toBe(false)
  })

  it("质量分低于阈值 → 降级", () => {
    expect(checkVoiceQuality(0.5).degrade).toBe(true)
  })

  it("质量分达标 → 放行", () => {
    expect(checkVoiceQuality(0.9).degrade).toBe(false)
  })
})

describe("视频生成成本熔断与降级（CC-10）", () => {
  it("预估成本超 maxCostPerRun → 熔断", () => {
    // 8 镜 × 3 候选 × 2 元 = 48 > 30
    const r = checkBudget(8, 3, 2, 30)
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/熔断/)
  })

  it("预估成本在预算内 → 放行", () => {
    // 8 镜 × 3 候选 × 1 元 = 24 <= 30
    expect(checkBudget(8, 3, 1, 30).ok).toBe(true)
  })

  it("单镜第 1 次全失败 → 重试 1 轮", () => {
    const r = resolveShotFailure(1)
    expect(r.retry).toBe(true)
    expect(r.degrade).toBe(false)
  })

  it("单镜第 2 次仍失败 → 降级 Ken Burns", () => {
    const r = resolveShotFailure(2)
    expect(r.retry).toBe(false)
    expect(r.degrade).toBe(true)
  })
})

describe("FFmpeg 合成（CC-11）", () => {
  it("音轨对齐：成片时长 = 各镜音轨时长之和", () => {
    const d = computeMasterDuration([{ durationMs: 1500 }, { durationMs: 2000 }, { durationMs: 500 }])
    expect(d).toBe(4) // 4000ms = 4s
  })

  it("FFmpeg 参数确定性可复现（同输入同输出，参数可入审计）", () => {
    const a = buildFfmpegParams({ shotsCount: 8, voiceTrackCount: 8, variants: ["16:9", "9:16"], highlightKeywords: ["重点", "方案"] })
    const b = buildFfmpegParams({ shotsCount: 8, voiceTrackCount: 8, variants: ["9:16", "16:9"], highlightKeywords: ["方案", "重点"] })
    expect(a).toBe(b)
    expect(a).toContain("audio_align=by_voice_track")
    expect(a).toContain("bgm_ducking=true")
  })

  it("FFmpeg 参数含字幕烧录 + 片头片尾 + 水印", () => {
    const p = buildFfmpegParams({
      shotsCount: 6,
      voiceTrackCount: 6,
      variants: ["9:16"],
      brandKit: { subtitleStyle: { font: "sans" }, watermark: "logo", intro: "intro.mp4", outro: "outro.mp4" },
    })
    expect(p).toContain("subtitle_style")
    expect(p).toContain("watermark=logo")
    expect(p).toContain("intro=intro.mp4")
    expect(p).toContain("outro=outro.mp4")
  })
})

describe("平台分发模式门禁（CC-12）", () => {
  it("DRAFT_ONLY 无需审批即放行", () => {
    expect(checkDistributionMode("DRAFT_ONLY", false).ok).toBe(true)
  })

  it("SEMI_AUTO 未审批即拒绝", () => {
    const r = checkDistributionMode("SEMI_AUTO", false)
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/approve-publish/)
  })

  it("SEMI_AUTO 已审批放行", () => {
    expect(checkDistributionMode("SEMI_AUTO", true).ok).toBe(true)
  })

  it("AUTO_APPROVED 禁用（无人值守全自动发布属非目标）", () => {
    expect(checkDistributionMode("AUTO_APPROVED", true).ok).toBe(false)
  })
})

describe("数据监控与反哺（CC-13）", () => {
  const snapshots = [
    { views: 100, completionRate: 0.5, engagement: 20, followers: 5, conversions: 2 },
    { views: 200, completionRate: 0.6, engagement: 30, followers: 8, conversions: 3 },
  ]

  it("聚合监控快照", () => {
    const s = summarizePerformance(snapshots)
    expect(s.totalViews).toBe(300)
    expect(s.avgCompletionRate).toBeCloseTo(0.55)
    expect(s.totalEngagement).toBe(50)
  })

  it("评估 vs 基线：完播率提升则保持", () => {
    const v = evaluateAgainstBaseline({ ...summarizePerformance(snapshots) }, { totalViews: 0, avgCompletionRate: 0.4, totalEngagement: 0, totalFollowers: 0, totalConversions: 0 })
    expect(v.improved).toBe(true)
  })

  it("下一条选题建议：取表现最好的钩子", () => {
    const s = suggestNextTopic([
      { hookType: "反常识开场", score: 0.8 },
      { hookType: "数据冲击", score: 0.6 },
    ])
    expect(s).toContain("反常识开场")
  })

  it("完播率低于阈值 → 降级 SEMI_AUTO", () => {
    const d = detectDegradation([{ completionRate: 0.2 }, { completionRate: 0.25 }])
    expect(d.degrade).toBe(true)
    expect(d.reason).toMatch(/降级 SEMI_AUTO/)
  })

  it("完播率达标 → 不降级", () => {
    expect(detectDegradation([{ completionRate: 0.5 }]).degrade).toBe(false)
  })
})

// ══════════════════════════════════════════════════════════════
// 爆款参考库（阶段 2.2：清洗/标准化/热度分）
// ══════════════════════════════════════════════════════════════

describe("parseCount（平台缩写计数清洗）", () => {
  it("数字与数字字符串", () => {
    expect(parseCount(12345)).toBe(12345n)
    expect(parseCount("6789")).toBe(6789n)
  })

  it("K/M/B 缩写", () => {
    expect(parseCount("1.2M")).toBe(1_200_000n)
    expect(parseCount("15K")).toBe(15_000n)
    expect(parseCount("2B")).toBe(2_000_000_000n)
  })

  it("非法输入按 0（不抛错）", () => {
    expect(parseCount(undefined)).toBe(0n)
    expect(parseCount("")).toBe(0n)
    expect(parseCount("abc")).toBe(0n)
    expect(parseCount(-5)).toBe(0n)
  })
})

describe("parseVideoIdFromUrl（URL 解析去重键）", () => {
  it("TikTok /video/{id} 与 /photo/{id}", () => {
    expect(parseVideoIdFromUrl("TIKTOK", "https://www.tiktok.com/@user/video/7300123456789012345")).toBe("7300123456789012345")
    expect(parseVideoIdFromUrl("TIKTOK", "https://www.tiktok.com/@user/photo/7300123456789012345")).toBe("7300123456789012345")
  })

  it("YouTube：shorts / youtu.be / watch?v=", () => {
    expect(parseVideoIdFromUrl("YOUTUBE_SHORTS", "https://www.youtube.com/shorts/abc123_XYZ")).toBe("abc123_XYZ")
    expect(parseVideoIdFromUrl("YOUTUBE_SHORTS", "https://youtu.be/abc123_XYZ")).toBe("abc123_XYZ")
    expect(parseVideoIdFromUrl("YOUTUBE_SHORTS", "https://www.youtube.com/watch?v=abc123_XYZ")).toBe("abc123_XYZ")
  })

  it("Reels：/reel/{id} 与 /reels/{id}", () => {
    expect(parseVideoIdFromUrl("REELS", "https://www.instagram.com/reel/Cxyz123/")).toBe("Cxyz123")
    expect(parseVideoIdFromUrl("REELS", "https://www.instagram.com/reels/Cxyz123/")).toBe("Cxyz123")
  })

  it("短链/非法 URL 返回 null", () => {
    expect(parseVideoIdFromUrl("TIKTOK", "https://vm.tiktok.com/ZMabcdef/")).toBeNull()
    expect(parseVideoIdFromUrl("TIKTOK", "not-a-url")).toBeNull()
  })
})

describe("computeTrendScore（热度分：衰减 + 互动加权）", () => {
  const base = { views: 1_000_000n, likes: 50_000n, comments: 5_000n, shares: 3_000n }
  const now = new Date("2026-08-18T00:00:00Z")

  it("新发布高分，7 天半衰，14 天约 1/4 衰减", () => {
    const fresh = computeTrendScore({ ...base, publishedAt: "2026-08-18T00:00:00Z", now })
    const d7 = computeTrendScore({ ...base, publishedAt: "2026-08-11T00:00:00Z", now })
    const d14 = computeTrendScore({ ...base, publishedAt: "2026-08-04T00:00:00Z", now })
    expect(fresh).toBeGreaterThan(d7)
    expect(d7).toBeCloseTo(fresh / 2, 0)
    expect(d14).toBeCloseTo(fresh / 4, 0)
  })

  it("同播放量下：分享/评论加权高于纯点赞（不触发 20% 封顶）", () => {
    const likeHeavy = computeTrendScore({ views: 1000n, likes: 20n, comments: 0n, shares: 0n, now })
    const commentHeavy = computeTrendScore({ views: 1000n, likes: 0n, comments: 20n, shares: 0n, now })
    const shareHeavy = computeTrendScore({ views: 1000n, likes: 0n, comments: 0n, shares: 20n, now })
    expect(commentHeavy).toBeGreaterThan(likeHeavy)
    expect(shareHeavy).toBeGreaterThan(commentHeavy)
  })

  it("零播放 → 0 分；输出 0-100 有界", () => {
    expect(computeTrendScore({ views: 0n, likes: 0n, comments: 0n, shares: 0n, now })).toBe(0)
    const viral = computeTrendScore({
      views: 10_000_000n, likes: 2_000_000n, comments: 500_000n, shares: 300_000n,
      publishedAt: now.toISOString(), now,
    })
    expect(viral).toBeLessThanOrEqual(100)
    expect(viral).toBeGreaterThan(0)
  })
})

describe("normalizeHotReference（清洗 + 标准化）", () => {
  const now = new Date("2026-08-18T00:00:00Z")

  it("完整输入：规范化大小写/默认值 + 自动算 engagementRate", () => {
    const r = normalizeHotReference({
      platform: "tiktok",
      sourceUrl: "https://www.tiktok.com/@u/video/7300123456789012345",
      title: "  Cleaning hack  ",
      views: "1.2M",
      likes: "60K",
      comments: "6K",
      shares: "3K",
    }, now)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.platform).toBe("TIKTOK")
    expect(r.value.videoId).toBe("7300123456789012345")
    expect(r.value.title).toBe("Cleaning hack")
    expect(r.value.views).toBe(1_200_000n)
    expect(r.value.region).toBe("US")
    expect(r.value.category).toBe("general")
    expect(r.value.locale).toBe("en")
    expect(r.value.engagementRate).toBeCloseTo(69000 / 1200000, 4)
    expect(r.value.trendScore).toBeGreaterThan(0)
  })

  it("显式 videoId 优先于 URL 解析", () => {
    const r = normalizeHotReference({
      platform: "REELS",
      videoId: "Cexplicit",
      sourceUrl: "https://www.instagram.com/reel/Cother/",
      title: "t",
    }, now)
    expect(r.ok && r.value.videoId).toBe("Cexplicit")
  })

  it("无效输入给结构化 reason 不抛错", () => {
    const badPlatform = normalizeHotReference({ platform: "DOUYIN", sourceUrl: "https://x.com/v/1", title: "t" }, now)
    expect(badPlatform.ok).toBe(false)
    if (badPlatform.ok) return
    expect(badPlatform.reason).toMatch(/不支持的平台/)

    const noTitle = normalizeHotReference({ platform: "TIKTOK", sourceUrl: "https://www.tiktok.com/@u/video/123", title: " " }, now)
    expect(noTitle.ok).toBe(false)

    const noId = normalizeHotReference({ platform: "TIKTOK", sourceUrl: "https://vm.tiktok.com/ZMabc/", title: "t" }, now)
    expect(noId.ok).toBe(false)
    if (noId.ok) return
    expect(noId.reason).toMatch(/无法解析 videoId/)
  })

  it("零播放 → engagementRate=0（不除零）", () => {
    const r = normalizeHotReference({
      platform: "TIKTOK",
      sourceUrl: "https://www.tiktok.com/@u/video/123",
      title: "t",
      views: 0,
    }, now)
    expect(r.ok && r.value.engagementRate).toBe(0)
  })

  it("非法 publishedAt 视为缺省（按采集时间算热度）", () => {
    const r = normalizeHotReference({
      platform: "TIKTOK",
      sourceUrl: "https://www.tiktok.com/@u/video/123",
      title: "t",
      publishedAt: "not-a-date",
    }, now)
    expect(r.ok && r.value.publishedAt).toBeUndefined()
  })
})
