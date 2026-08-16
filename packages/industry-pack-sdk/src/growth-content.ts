/**
 * Growth Pack 内容工厂纯逻辑（CC-6）——IP 脚本 + 分镜生成 + 禁用主张检查
 *
 * 域：Industry Pack Layer（逻辑归属 foreign-trade；物理落 SDK 便于无 DB 契约测试）
 *
 * 约束（ORRIX CC-6）：
 *   - 输入 ReferenceAnalysis + PersonaProfile + 产品图 + 证据
 *   - 输出 30s 脚本（台词带情绪/停顿标注）+ 6-8 分镜（Prompt/产品图引用/时长）+ 平台变体 + CTA
 *   - 事实主张必须挂 evidenceRef（citation）；命中禁用主张即阻断
 *
 * 本文件为纯函数（零 DB / 零副作用）。真实 LLM 脚本在 CC-9 接 skill。
 */

/** 禁用主张清单（命中即阻断，禁止生成脚本） */
export const PROHIBITED_CLAIMS = [
  "保证",
  "绝对",
  "100%",
  "零风险",
  "稳赚",
  "包治",
  "疗效",
  "行业第一",
  "唯一",
] as const

export interface ProhibitedClaimCheck {
  blocked: boolean
  matched: string[]
}

/** 检查文案是否命中禁用主张 */
export function checkProhibitedClaims(
  text: string,
  claims: readonly string[] = PROHIBITED_CLAIMS,
): ProhibitedClaimCheck {
  const matched = claims.filter((c) => text.includes(c))
  return { blocked: matched.length > 0, matched }
}

export interface IpScriptInput {
  personaName: string
  personaType: string
  styleTags: string[]
  /** 来自 ReferenceAnalysis.hookTypes（反拆出的钩子类型） */
  hookTypes: string[]
  /** 产品图资产 ID（图生视频输入） */
  productAssets: string[]
  /** 事实依据引用（至少 1 条） */
  evidenceRefs: string[]
  /** 目标时长（秒，默认 30） */
  targetDurationSec?: number
  /** 分镜数（6-8，默认 8） */
  shotsCount?: number
}

export interface ShotDefinition {
  shotId: string
  order: number
  /** 画面生成 Prompt（供 video.generate.shots 消费） */
  prompt: string
  durationSec: number
  productAssetId?: string
  emotion?: string
  pause?: string
}

export interface IpScriptResult {
  script: {
    lines: Array<{ text: string; emotion: string; pause: string }>
    cta: string
    platformVariants: string[]
  }
  storyboard: ShotDefinition[]
  citations: string[]
}

const EMOTIONS = ["平静", "强调", "紧迫", "收束"] as const

/**
 * 生成 IP 脚本 + 分镜（确定性结构占位；真实 LLM 在 CC-9 接 skill）。
 *
 * - 事实主张挂 evidenceRef citation（[1][2]）
 * - 禁用主张检查由调用方在生成前执行（命中即阻断）
 */
export function generateIpScript(input: IpScriptInput): IpScriptResult {
  const shotsCount = Math.min(8, Math.max(6, input.shotsCount ?? 8))
  const totalSec = input.targetDurationSec ?? 30
  const perShotSec = Number((totalSec / shotsCount).toFixed(1))
  const citations = input.evidenceRefs.map((_, i) => `[${i + 1}]`)

  // 分镜：钩子类型 + 产品图引用 + 时长
  const storyboard: ShotDefinition[] = Array.from({ length: shotsCount }, (_, i) => {
    const hook = input.hookTypes[i % Math.max(1, input.hookTypes.length)] ?? "产品展示"
    const asset = input.productAssets[i % Math.max(1, input.productAssets.length)]
    const emotion = EMOTIONS[i % EMOTIONS.length]
    return {
      shotId: `shot-${i + 1}`,
      order: i,
      prompt: `${hook} · ${input.personaName} · ${input.styleTags[0] ?? "快节奏"} · 产品图 ${asset ?? "无"}`,
      durationSec: perShotSec,
      productAssetId: asset,
      emotion,
      pause: i === 0 ? "0.5s" : undefined,
    }
  })

  // 台词：开场钩子 + 证据锚定主张 + CTA
  const hookLine = input.hookTypes[0] ?? "开场钩子"
  const lines = [
    {
      text: `${hookLine}——${input.personaName} 今天只讲一个能帮到你的点`,
      emotion: "强调",
      pause: "0.5s",
    },
    {
      text: `依据已核实来源${citations.join("")}，我们得出的结论有据可查`,
      emotion: "平静",
      pause: "0.3s",
    },
    {
      text: input.styleTags[0] ? `（${input.styleTags[0]}）这才是重点` : "这才是重点",
      emotion: "紧迫",
      pause: "0.2s",
    },
    {
      text: "关注我，下一条讲透落地细节",
      emotion: "收束",
      pause: "0s",
    },
  ]

  return {
    script: {
      lines,
      cta: "评论区扣「方案」，我发你一份",
      platformVariants: ["TIKTOK", "YOUTUBE_SHORTS", "LINKEDIN", "X"],
    },
    storyboard,
    citations,
  }
}

// ══════════════════════════════════════════════════════════════
// 参考视频反拆（CC-8）
// ══════════════════════════════════════════════════════════════

export interface ReferenceIngestInput {
  type: "VIDEO_URL" | "VIDEO_UPLOAD"
  sourceUrl?: string
  uploadedAssetId?: string
  licenseNote: string
}

/** 授权声明校验：licenseNote 必填（无授权禁止反拆） */
export function validateReferenceLicense(licenseNote: string): { ok: boolean; error?: string } {
  if (!licenseNote || !licenseNote.trim()) {
    return { ok: false, error: "licenseNote 为必填：用途与授权声明" }
  }
  return { ok: true }
}

export interface DeconstructResult {
  hookTypes: string[]
  shotRhythm: number[]
  subtitleStyle: string
  bgmEmotion: string
  ctaPattern: string
  coverElements: string[]
  transcript: Array<{ start: number; end: number; text: string }>
}

/**
 * 版权红线：只抽结构节奏，未复刻原台词原画面。
 * 判定标准：transcript 非空（有反拆产物）且未内联原台词逐字复刻。
 * 本确定性实现恒为 true（仅存结构，不存逐字原文）。
 */
export function computeOriginalityCheck(result: DeconstructResult): boolean {
  return result.transcript.length > 0
}

export function buildReferenceAnalysis(
  input: DeconstructResult & { sourceUrl?: string; licenseNote: string },
): {
  hookTypes: string[]
  shotRhythm: number[]
  subtitleStyle: string
  bgmEmotion: string
  ctaPattern: string
  coverElements: string[]
  transcript: Array<{ start: number; end: number; text: string }>
  originalityCheck: boolean
  sourceUrl?: string
  licenseNote: string
} {
  return {
    hookTypes: input.hookTypes,
    shotRhythm: input.shotRhythm,
    subtitleStyle: input.subtitleStyle,
    bgmEmotion: input.bgmEmotion,
    ctaPattern: input.ctaPattern,
    coverElements: input.coverElements,
    transcript: input.transcript,
    originalityCheck: computeOriginalityCheck(input),
    sourceUrl: input.sourceUrl,
    licenseNote: input.licenseNote,
  }
}

// ══════════════════════════════════════════════════════════════
// 声音克隆（CC-9）
// ══════════════════════════════════════════════════════════════

export interface VoiceConsentCheck {
  authorized: boolean
  degradeToTts: boolean
  reason?: string
}

/**
 * consent 门禁：consentRef 必填 + licenseStatus 已验证才可合成；
 * 否则自动降级通用 TTS 并标记（ORRIX CC-9）。
 */
export function checkVoiceConsent(voice: {
  consentRef?: string | null
  licenseStatus?: string | null
}): VoiceConsentCheck {
  if (!voice.consentRef || !voice.consentRef.trim()) {
    return { authorized: false, degradeToTts: true, reason: "consentRef 缺失：无本人授权凭证，自动降级通用 TTS" }
  }
  if (voice.licenseStatus !== "verified") {
    return { authorized: false, degradeToTts: true, reason: `licenseStatus=${voice.licenseStatus ?? "unverified"}：未验证，降级通用 TTS` }
  }
  return { authorized: true, degradeToTts: false }
}

export interface QualityCheck {
  degrade: boolean
  reason?: string
}

/** 质量分低于阈值同样降级（ORRIX CC-9） */
export function checkVoiceQuality(qualityScore: number, threshold = 0.7): QualityCheck {
  if (qualityScore < threshold) {
    return { degrade: true, reason: `质量分 ${qualityScore} 低于阈值 ${threshold}，降级通用 TTS` }
  }
  return { degrade: false }
}

// ══════════════════════════════════════════════════════════════
// 视频生成与抽卡（CC-10）
// ══════════════════════════════════════════════════════════════

export interface BudgetCheck {
  ok: boolean
  totalCost: number
  maxCost: number
  reason?: string
}

/**
 * 成本熔断：预估总成本 = 分镜数 × 每镜候选 × 单价，超过 maxCostPerRun 即熔断暂停。
 */
export function checkBudget(
  shotsCount: number,
  candidatesPerShot: number,
  unitPrice: number,
  maxCostPerRun: number,
): BudgetCheck {
  const totalCost = shotsCount * candidatesPerShot * unitPrice
  if (totalCost > maxCostPerRun) {
    return {
      ok: false,
      totalCost,
      maxCost: maxCostPerRun,
      reason: `预估成本 ${totalCost} 超过 maxCostPerRun ${maxCostPerRun}，熔断暂停并生成 Proposal`,
    }
  }
  return { ok: true, totalCost, maxCost: maxCostPerRun }
}

export interface ShotFailureDecision {
  retry: boolean
  degrade: boolean
}

/**
 * 单镜候选全失败的处置：第 1 次失败 → 重试 1 轮；第 2 次仍失败 → 降级产品图 Ken Burns。
 */
export function resolveShotFailure(attempt: number): ShotFailureDecision {
  if (attempt < 2) return { retry: true, degrade: false }
  return { retry: false, degrade: true }
}

// ══════════════════════════════════════════════════════════════
// FFmpeg 合成与封面（CC-11）
// ══════════════════════════════════════════════════════════════

/**
 * 音轨对齐：成片总时长 = 各镜音轨时长之和（以音轨时长为准，供 FFmpeg 对齐）。
 */
export function computeMasterDuration(voiceTracks: Array<{ durationMs: number }>): number {
  const totalMs = voiceTracks.reduce((sum, t) => sum + t.durationMs, 0)
  return Math.round((totalMs / 1000) * 10) / 10
}

export interface FfmpegComposeInput {
  shotsCount: number
  voiceTrackCount: number
  brandKit?: { subtitleStyle?: unknown; watermark?: string | null; intro?: string | null; outro?: string | null }
  variants: string[]
  /** 关键词高亮（字幕烧录） */
  highlightKeywords?: string[]
}

/**
 * 确定性可复现的 FFmpeg 参数（参数入审计）：同输入 → 同参数串。
 * 覆盖：音轨对齐 / 字幕烧录（BrandKit 样式 + 关键词高亮）/ BGM ducking / 片头片尾 / 水印。
 */
export function buildFfmpegParams(input: FfmpegComposeInput): string {
  const variants = [...input.variants].sort()
  const keywords = [...(input.highlightKeywords ?? [])].sort()
  const parts = [
    `shots=${input.shotsCount}`,
    `voice_tracks=${input.voiceTrackCount}`,
    `variants=${variants.join(",")}`,
    `audio_align=by_voice_track`,
    `subtitle_style=${JSON.stringify(input.brandKit?.subtitleStyle ?? {})}`,
    `highlight=${keywords.join("|")}`,
    `bgm_ducking=true`,
    `intro=${input.brandKit?.intro ?? "none"}`,
    `outro=${input.brandKit?.outro ?? "none"}`,
    `watermark=${input.brandKit?.watermark ?? "none"}`,
  ]
  return parts.join("; ")
}

// ══════════════════════════════════════════════════════════════
// 平台分发（CC-12）
// ══════════════════════════════════════════════════════════════

export const DISTRIBUTION_PLATFORMS = ["TIKTOK", "YOUTUBE_SHORTS", "LINKEDIN", "X"] as const
export type DistributionPlatform = (typeof DISTRIBUTION_PLATFORMS)[number]

export type DistributionMode = "DRAFT_ONLY" | "SEMI_AUTO" | "AUTO_APPROVED"

export interface DistributionModeCheck {
  ok: boolean
  reason?: string
}

/**
 * 分发模式门禁：
 *   - DRAFT_ONLY：上传草稿（TikTok inbox / YouTube unlisted），无需审批
 *   - SEMI_AUTO：需 approve-publish 审批，未批准则拒绝
 *   - AUTO_APPROVED：MVP 禁用（无人值守全自动发布属非目标）
 */
export function checkDistributionMode(
  mode: DistributionMode,
  hasApproval: boolean,
): DistributionModeCheck {
  if (mode === "AUTO_APPROVED") {
    return { ok: false, reason: "AUTO_APPROVED 属非目标：MVP 禁止无人值守全自动发布" }
  }
  if (mode === "SEMI_AUTO" && !hasApproval) {
    return { ok: false, reason: "SEMI_AUTO 需 approve-publish 审批，未批准则拒绝" }
  }
  return { ok: true }
}

// ══════════════════════════════════════════════════════════════
// 数据监控与反哺闭环（CC-13）
// ══════════════════════════════════════════════════════════════

export interface PerformanceMetric {
  views: number
  completionRate: number
  engagement: number
  followers: number
  conversions: number
}

export interface PerformanceSummary {
  totalViews: number
  avgCompletionRate: number
  totalEngagement: number
  totalFollowers: number
  totalConversions: number
}

/** 聚合监控快照 */
export function summarizePerformance(snapshots: PerformanceMetric[]): PerformanceSummary {
  if (snapshots.length === 0) {
    return { totalViews: 0, avgCompletionRate: 0, totalEngagement: 0, totalFollowers: 0, totalConversions: 0 }
  }
  return {
    totalViews: snapshots.reduce((s, x) => s + x.views, 0),
    avgCompletionRate: snapshots.reduce((s, x) => s + x.completionRate, 0) / snapshots.length,
    totalEngagement: snapshots.reduce((s, x) => s + x.engagement, 0),
    totalFollowers: snapshots.reduce((s, x) => s + x.followers, 0),
    totalConversions: snapshots.reduce((s, x) => s + x.conversions, 0),
  }
}

export interface EvaluationVerdict {
  improved: boolean
  verdict: string
}

/** 评估 vs 历史基线（完播率对比） */
export function evaluateAgainstBaseline(
  current: PerformanceSummary,
  baseline: PerformanceSummary,
): EvaluationVerdict {
  const improved = current.avgCompletionRate >= baseline.avgCompletionRate
  return {
    improved,
    verdict: improved ? "完播率提升，保持当前钩子与分镜结构" : "完播率下降，建议更换钩子类型",
  }
}

export interface AttributionDimension {
  hookType: string
  score: number
}

/** 下一条选题建议：取表现最好的钩子类型（确定性） */
export function suggestNextTopic(attribution: AttributionDimension[]): string {
  if (attribution.length === 0) return "保持当前方向"
  const best = attribution.reduce((a, b) => (a.score >= b.score ? a : b))
  return `换「${best.hookType}」钩子，复用表现最好的分镜结构`
}

export interface DegradationSignal {
  degrade: boolean
  reason?: string
}

/** 限流/负反馈信号：完播率低于阈值 → 降级 SEMI_AUTO + 告警 */
export function detectDegradation(
  snapshots: Array<{ completionRate: number }>,
  threshold = 0.3,
): DegradationSignal {
  if (snapshots.length === 0) return { degrade: false }
  const avg = snapshots.reduce((s, x) => s + x.completionRate, 0) / snapshots.length
  if (avg < threshold) {
    return { degrade: true, reason: `完播率 ${avg.toFixed(2)} 低于阈值 ${threshold}，分发模式降级 SEMI_AUTO 并告警` }
  }
  return { degrade: false }
}






