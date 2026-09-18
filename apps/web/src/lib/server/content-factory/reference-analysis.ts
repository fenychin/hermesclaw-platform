import { createHash } from "node:crypto"
import { z } from "zod"
import { AppException } from "@/lib/server/exceptions"

/**
 * ReferenceAnalysis 纯函数模块（Prompt 4 执行正文第 4 条 + 注入 2）。
 *
 * MVP 仅接受用户填写的结构化摘要/字幕文本（禁止上传/抓取受版权保护视频）；
 * 输出 Hook 类型 / 叙事结构 / 镜头节奏 / CTA 形式，且必须携带
 * adaptationConstraints 防复刻正向约束。分析为确定性规则引擎（同输入同输出），
 * 不调用任何网络/模型。legacy ReferenceAnalysis 表（growth pack 基线）不迁移、
 * 不复用；本模块输出仅以 Json 快照形式落在 VideoScript.referenceAnalysisSnapshot。
 */

export const REFERENCE_ANALYZER_VERSION = "rule-v1"

/** 输入：用户填写的结构化摘要/字幕文本（无 sourceUrl、无媒体文件） */
export const referenceAnalysisInputSchema = z.object({
  title: z.string().trim().max(200, "标题不得超过 200 字").default(""),
  summary: z.string().trim().min(1, "结构化摘要不能为空").max(2000, "结构化摘要不得超过 2000 字"),
  /** 字幕文本（可选） */
  transcript: z.string().trim().max(5000, "字幕文本不得超过 5000 字").default(""),
})

export type ReferenceAnalysisInput = z.infer<typeof referenceAnalysisInputSchema>

/** Hook 类型（冻结词表：提问/痛点/反差/数据/故事/直给） */
export const HOOK_TYPE_KEYS = ["question", "pain_point", "surprise", "numbers", "story", "direct"] as const

/** 叙事结构（冻结词表：问题-方案/故事弧/清单/演示先行/证言） */
export const NARRATIVE_STRUCTURE_KEYS = [
  "problem_solution",
  "story_arc",
  "listicle",
  "demo_first",
  "testimonial",
] as const

/** 镜头节奏（冻结词表：快切/平稳/慢热/混合） */
export const SHOT_RHYTHM_KEYS = ["fast_cuts", "steady", "slow_build", "mixed"] as const

/** CTA 形式（冻结词表：关注/评论/主页链接/直接购买/询盘咨询） */
export const CTA_PATTERN_KEYS = ["follow", "comment", "link_in_bio", "direct_purchase", "inquiry"] as const

export type HookType = (typeof HOOK_TYPE_KEYS)[number]
export type NarrativeStructure = (typeof NARRATIVE_STRUCTURE_KEYS)[number]
export type ShotRhythm = (typeof SHOT_RHYTHM_KEYS)[number]
export type CtaPattern = (typeof CTA_PATTERN_KEYS)[number]

/**
 * 复刻请求防御：输入文本出现以下模式即拒绝（红线 R4——禁止存储/输出
 * 「复刻原画面、人物、品牌、音乐」的指令）。中英双语词表。
 */
export const REPLICATION_REQUEST_PATTERNS = [
  "复刻原",
  "复刻画面",
  "复刻同款",
  "照搬画面",
  "照抄",
  "仿制原片",
  "1:1还原",
  "1比1还原",
  "逐帧复刻",
  "一模一样地还原",
  "copy the original footage",
  "replicate the original",
  "clone the video",
] as const

export interface ReferenceAnalysis {
  hookType: HookType
  narrativeStructure: NarrativeStructure
  shotRhythm: ShotRhythm
  ctaPattern: CtaPattern
  /** 防复刻正向约束（注入 2 硬性要求：非空；固定基线 + 结构参考声明） */
  adaptationConstraints: string[]
  /** 输入确定性指纹（sha256 前 16 位，供追溯链） */
  sourceFingerprint: string
  analyzerVersion: string
}

function containsAny(text: string, patterns: readonly string[]): boolean {
  const lower = text.toLowerCase()
  return patterns.some((pattern) => lower.includes(pattern.toLowerCase()))
}

/** 规则 1：Hook 类型判定（开头 120 字优先，缺失回退全文） */
function detectHookType(text: string): HookType {
  const head = text.slice(0, 120)
  if (head.includes("？") || head.includes("?")) return "question"
  if (/\d+(\.\d+)?\s*[%％倍年天个条]|第?\d+[大条个]/.test(head)) return "numbers"
  if (containsAny(head, ["痛", "难", "烦", "累", "头疼", "困扰"])) return "pain_point"
  if (containsAny(head, ["突然", "竟然", "居然", "没想到", "反转"])) return "surprise"
  if (containsAny(head, ["故事", "经历", "当初", "那年", "第一次"])) return "story"
  return "direct"
}

/** 规则 2：叙事结构判定 */
function detectNarrativeStructure(text: string): NarrativeStructure {
  if (/第[一二三四五1-5].{0,30}第[一二三四五1-5]/.test(text)) return "listicle"
  if (containsAny(text, ["问题", "痛点", "解决方案", "怎么办", "如何解决"]) && containsAny(text, ["方案", "解决", "推荐", "建议"])) {
    return "problem_solution"
  }
  if (containsAny(text, ["故事", "经历", "一开始", "后来", "最终"])) return "story_arc"
  if (containsAny(text, ["客户说", "买家反馈", "好评", "证言", "复购"])) return "testimonial"
  return "demo_first"
}

/** 规则 3：镜头节奏判定 */
function detectShotRhythm(text: string): ShotRhythm {
  if (containsAny(text, ["快切", "快速切换", "高频剪辑", "每个镜头"])) return "fast_cuts"
  if (containsAny(text, ["慢镜头", "缓慢", "渐入", "节奏放慢"])) return "slow_build"
  if (containsAny(text, ["节奏变化", "先快后慢", "先慢后快", "张弛"])) return "mixed"
  return "steady"
}

/** 规则 4：CTA 形式判定 */
function detectCtaPattern(text: string): CtaPattern {
  if (containsAny(text, ["询盘", "咨询", "联系", "私信报价"])) return "inquiry"
  if (containsAny(text, ["购买", "下单", "抢购", "立即买"])) return "direct_purchase"
  if (containsAny(text, ["主页", "链接", "bio", "官网"])) return "link_in_bio"
  if (containsAny(text, ["评论", "留言", "扣"])) return "comment"
  return "follow"
}

/** 防复刻正向约束（固定基线 + 动态结构参考声明；注入 2 要求非空） */
function buildAdaptationConstraints(analysis: {
  hookType: string
  narrativeStructure: string
  ctaPattern: string
}): string[] {
  return [
    "仅借鉴结构与节奏，不复刻原画面、人物、品牌标识或音乐",
    "所有画面使用自有素材或已授权素材，素材引用须通过授权校验（assertAssetUsable）",
    "文案为原创改写，不照搬原文表述",
    "BGM 仅使用已授权曲库，不引用原片音频",
    "生成提示词不得包含指向原片人物/品牌/音乐的复刻指令",
    `结构参考声明：hookType=${analysis.hookType} / narrativeStructure=${analysis.narrativeStructure} / ctaPattern=${analysis.ctaPattern} 仅作结构参考，不作画面复刻依据`,
  ]
}

/** 输入确定性指纹（规范化后 sha256 前 16 位） */
function fingerprint(input: ReferenceAnalysisInput): string {
  const normalized = [input.title, input.summary, input.transcript].join("\u0000")
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16)
}

/**
 * 结构化摘要/字幕 → 确定性参考解析。
 * - 复刻请求防御：输入命中 REPLICATION_REQUEST_PATTERNS 之一即抛
 *   REFERENCE_REPLICATION_REQUESTED（400），不产生任何输出
 * - 输出必含非空 adaptationConstraints（防复刻正向约束）
 */
export function analyzeReference(input: ReferenceAnalysisInput): ReferenceAnalysis {
  const text = `${input.title}\n${input.summary}\n${input.transcript}`
  const hit = REPLICATION_REQUEST_PATTERNS.find((pattern) =>
    text.toLowerCase().includes(pattern.toLowerCase()),
  )
  if (hit) {
    throw new AppException(
      "REFERENCE_REPLICATION_REQUESTED",
      `参考内容解析拒绝：检测到复刻请求（"${hit}"）。仅允许借鉴结构与节奏，禁止复刻原画面、人物、品牌或音乐`,
      400,
    )
  }

  const analysis: ReferenceAnalysis = {
    hookType: detectHookType(text),
    narrativeStructure: detectNarrativeStructure(text),
    shotRhythm: detectShotRhythm(text),
    ctaPattern: detectCtaPattern(text),
    adaptationConstraints: [],
    sourceFingerprint: fingerprint(input),
    analyzerVersion: REFERENCE_ANALYZER_VERSION,
  }
  analysis.adaptationConstraints = buildAdaptationConstraints(analysis)
  return analysis
}
