// @vitest-environment node
import { describe, it, expect } from "vitest"
import { mockStrategyProvider } from "../strategy-provider"

const BASE_INPUT = {
  campaign: {
    name: "秋季大促",
    businessGoal: "conversion",
    targetAudience: null,
    channels: ["short_video", "feed_post"],
    locale: "zh-CN",
    deadline: null,
  },
  brandKit: { name: "测试品牌", toneOfVoice: "professional" },
  products: [
    {
      id: "prod-1",
      name: "焕采面霜",
      sellingPoints: ["8 小时长效保湿"],
      targetUsers: ["干皮通勤族"],
      useCases: ["办公室补涂"],
      cta: null,
      priceRange: "199-299 元",
    },
  ],
  hotSummary: null,
  avoidTerms: [],
}

describe("mockStrategyProvider（M2-B 策略提供者）", () => {
  it("确定性：同输入两次调用输出完全一致（验收增补第 1 条）", () => {
    const first = mockStrategyProvider.generateDrafts(BASE_INPUT)
    const second = mockStrategyProvider.generateDrafts(BASE_INPUT)

    expect(JSON.parse(JSON.stringify(first))).toEqual(JSON.parse(JSON.stringify(second)))
  })

  it("输出 3 个草案，九要素结构完整且非空", () => {
    const drafts = mockStrategyProvider.generateDrafts(BASE_INPUT)

    expect(drafts).toHaveLength(3)
    for (const draft of drafts) {
      expect(draft.objective.trim().length).toBeGreaterThan(0)
      expect(draft.targetAudience.trim().length).toBeGreaterThan(0)
      expect(draft.creativeAngle.trim().length).toBeGreaterThan(0)
      expect(draft.hook.trim().length).toBeGreaterThan(0)
      expect(draft.keyMessage.trim().length).toBeGreaterThan(0)
      expect(draft.proof.trim().length).toBeGreaterThan(0)
      expect(draft.cta.trim().length).toBeGreaterThan(0)
      expect(draft.riskNotes.trim().length).toBeGreaterThan(0)
      expect(draft.channelSpec.channel.length).toBeGreaterThan(0)
      expect(draft.channelSpec.format.length).toBeGreaterThan(0)
    }
  })

  it("3 个草案创意角度互不相同，且策略输出包含商品卖点与品牌名", () => {
    const drafts = mockStrategyProvider.generateDrafts(BASE_INPUT)
    const angles = drafts.map((draft) => draft.creativeAngle)

    expect(new Set(angles).size).toBe(3)
    const allText = drafts.map((draft) => `${draft.hook}${draft.keyMessage}`).join("")
    expect(allText).toContain("焕采面霜")
    expect(allText).toContain("8 小时长效保湿")
  })

  it("渠道规格按 campaign.channels 轮转分配（不足时回退 short_video）", () => {
    const drafts = mockStrategyProvider.generateDrafts(BASE_INPUT)

    expect(drafts[0].channelSpec.channel).toBe("short_video")
    expect(drafts[1].channelSpec.channel).toBe("feed_post")
    expect(drafts[2].channelSpec.channel).toBe("short_video")

    const noChannel = mockStrategyProvider.generateDrafts({
      ...BASE_INPUT,
      campaign: { ...BASE_INPUT.campaign, channels: [] },
    })
    expect(noChannel.every((draft) => draft.channelSpec.channel === "short_video")).toBe(true)
  })

  it("businessGoal 驱动内容目标与 CTA 兜底链", () => {
    const conversion = mockStrategyProvider.generateDrafts(BASE_INPUT)
    expect(conversion[0].objective).toContain("转化")
    expect(conversion[0].cta).toBe("立即购买")

    const withProductCta = mockStrategyProvider.generateDrafts({
      ...BASE_INPUT,
      products: [{ ...BASE_INPUT.products[0], cta: "去官方店下单" }],
    })
    expect(withProductCta[0].cta).toBe("去官方店下单")

    const awareness = mockStrategyProvider.generateDrafts({
      ...BASE_INPUT,
      campaign: { ...BASE_INPUT.campaign, businessGoal: "awareness" },
    })
    expect(awareness[0].objective).toContain("认知")
  })

  it("avoidTerms 必须被剔除（含大小写变体），输出对禁用词零命中", () => {
    const drafts = mockStrategyProvider.generateDrafts({
      ...BASE_INPUT,
      products: [{ ...BASE_INPUT.products[0], name: "Best 最便宜面霜" }],
      avoidTerms: ["最便宜", "BEST"],
    })

    const allText = drafts
      .map((draft) => `${draft.hook}${draft.keyMessage}${draft.proof}${draft.cta}`)
      .join("")
    expect(allText).not.toContain("最便宜")
    expect(allText).not.toMatch(/best/i)
  })

  it("hotSummary 注入风险提示（结构元数据只进文本，不污染渠道规格）", () => {
    const drafts = mockStrategyProvider.generateDrafts({
      ...BASE_INPUT,
      hotSummary: "竞品爆款对比话题热度上升",
    })

    expect(drafts[0].riskNotes).toContain("竞品爆款对比话题热度上升")
    expect(drafts[0].channelSpec).toEqual({
      channel: "short_video",
      format: "9:16 竖版短视频",
      durationHint: "15-30s",
    })
  })

  it("provider 标识可追溯：name=mock + providerVersion=mock-v1", () => {
    expect(mockStrategyProvider.name).toBe("mock")
    expect(mockStrategyProvider.providerVersion).toBe("mock-v1")
  })
})
