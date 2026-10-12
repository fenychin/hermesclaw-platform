/**
 * 策略提供者契约（M2-B Prompt 3 执行正文第 3 条）：
 * 输入 BrandKit + Product + Campaign 目标 + 可选热点/参考摘要，
 * 输出 3 个结构化创意角度草案。接口按可替换设计（P9-1 接 callLlmJson 真实版），
 * MockStrategyProvider 必须确定性（同输入同输出，测试可重复）+ providerVersion 追溯。
 */

export interface StrategyProductInput {
  id: string
  name: string
  sellingPoints: string[]
  targetUsers: string[]
  useCases: string[]
  cta?: string | null
  priceRange?: string | null
}

export interface StrategyInput {
  campaign: {
    name: string
    businessGoal: string
    targetAudience?: string | null
    channels: string[]
    locale?: string | null
    deadline?: Date | null
  }
  brandKit: {
    name: string
    toneOfVoice?: string | null
  }
  products: StrategyProductInput[]
  hotSummary?: string | null
  /** 合规避让词（BrandKit.disallowedTerms 透传，Provider 必须在输出中剔除） */
  avoidTerms?: string[]
}

/** 渠道规格（策略输出九要素之一，落库 channelSpec Json） */
export interface StrategyChannelSpec {
  channel: string
  format: string
  durationHint: string
}

/**
 * 策略输出九要素：内容目标 / 目标受众 / Hook / 核心卖点 / 证据或信任元素 /
 * CTA / 渠道规格 / 风险提示 / 推荐模板。
 */
export interface StrategyDraft {
  objective: string
  targetAudience: string
  creativeAngle: string
  hook: string
  keyMessage: string
  proof: string
  cta: string
  channelSpec: StrategyChannelSpec
  riskNotes: string
  /** Mock 不推荐具体模板（模板选择权留给人工），真实 Provider 由 LLM 给出 */
  recommendedTemplateId: null
  recommendedTemplateNote: string
}

export interface StrategyProvider {
  readonly name: string
  readonly providerVersion: string
  generateDrafts(input: StrategyInput): StrategyDraft[]
}

const BUSINESS_GOAL_PLAYBOOK: Record<
  string,
  { objective: string; ctaFallback: string }
> = {
  awareness: { objective: "提升品牌认知与曝光", ctaFallback: "关注我们，了解更多" },
  lead_generation: { objective: "获取高意向销售线索", ctaFallback: "点击领取专属方案" },
  conversion: { objective: "推动下单转化", ctaFallback: "立即购买" },
  retention: { objective: "唤醒老客复购", ctaFallback: "回购享会员专属价" },
}

const CHANNEL_FALLBACK = "short_video"

const ANGLE_NAMES = ["痛点直击", "场景演示", "信任背书"] as const

function firstOr(list: string[], fallback: string): string {
  return list.find((item) => item.trim().length > 0) ?? fallback
}

/** 合规避让：从输出文本中剔除 avoidTerms（大小写不敏感，确定性） */
function sanitizeText(text: string, avoidTerms: string[]): string {
  let out = text
  for (const term of avoidTerms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    out = out.replace(new RegExp(escaped, "gi"), "")
  }
  return out.replace(/\s{2,}/g, " ").trim()
}

export const mockStrategyProvider: StrategyProvider = {
  name: "mock",
  providerVersion: "mock-v1",
  generateDrafts(input: StrategyInput): StrategyDraft[] {
    const avoidTerms = (input.avoidTerms ?? []).filter((term) => term.trim().length > 0)
    const playbook = BUSINESS_GOAL_PLAYBOOK[input.campaign.businessGoal] ?? {
      objective: "达成营销目标",
      ctaFallback: "了解更多",
    }
    const brand = input.brandKit.name
    const primary = input.products[0]
    const product = primary?.name ?? "本品"
    const sellingPoints = primary?.sellingPoints ?? []
    const useCases = primary?.useCases ?? []
    const targetUsers = primary?.targetUsers ?? []

    const targetAudience =
      input.campaign.targetAudience?.trim() || firstOr(targetUsers, "泛兴趣人群")
    const pain = firstOr(targetUsers, "选择困难")
    const scene = firstOr(useCases, "日常使用")
    const selling = firstOr(sellingPoints, "核心卖点")
    const price = primary?.priceRange?.trim() || "以商品页实时价格为准"
    const cta = primary?.cta?.trim() || playbook.ctaFallback
    const hotSuffix = input.hotSummary?.trim()
      ? `（结合热点参考：${input.hotSummary.trim()}）`
      : ""

    const drafts: StrategyDraft[] = ANGLE_NAMES.map((creativeAngle, index) => {
      const channel = input.campaign.channels[index % input.campaign.channels.length] ?? CHANNEL_FALLBACK
      let hook: string
      let keyMessage: string
      let proof: string
      if (index === 0) {
        hook = `还在为「${pain}」烦恼？${product} 一招解决`
        keyMessage = `${product}：${selling}`
        proof = `真实使用场景：${scene}`
      } else if (index === 1) {
        hook = `${scene}的 30 秒，看看${product}怎么用`
        keyMessage = `${product} 让${scene}更简单：${selling}`
        proof = `场景实测：${scene}`
      } else {
        hook = `为什么${brand}的${product}值得回购？`
        keyMessage = `${product} 的${selling}，经得起验证`
        proof = `透明价格与正品保障：${price}`
      }
      const raw: StrategyDraft = {
        objective: playbook.objective,
        targetAudience,
        creativeAngle,
        hook,
        keyMessage,
        proof,
        cta,
        channelSpec: { channel, format: "9:16 竖版短视频", durationHint: "15-30s" },
        riskNotes:
          "注意核对价格承诺与效果表述，遵守品牌合规词库；热点引用需核实来源与时效。" + hotSuffix,
        recommendedTemplateId: null,
        recommendedTemplateNote: "Mock Provider 不推荐具体模板，由人工在发布前选择",
      }
      return {
        ...raw,
        hook: sanitizeText(raw.hook, avoidTerms),
        keyMessage: sanitizeText(raw.keyMessage, avoidTerms),
        proof: sanitizeText(raw.proof, avoidTerms),
        cta: sanitizeText(raw.cta, avoidTerms),
        objective: sanitizeText(raw.objective, avoidTerms),
        targetAudience: sanitizeText(raw.targetAudience, avoidTerms),
        creativeAngle: sanitizeText(raw.creativeAngle, avoidTerms),
        riskNotes: sanitizeText(raw.riskNotes, avoidTerms),
      }
    })

    return drafts
  },
}
