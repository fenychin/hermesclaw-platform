/**
 * Growth Pack 获客纯逻辑（CC-3）——去重 / 字段最小化 / 可解释评分 / 导入校验
 *
 * 域：Industry Pack Layer（industry-packs/foreign-trade）
 * 迁移记录：Phase 5 底座剥离自 industry-pack-sdk 迁入（纯函数，零 DB / 零副作用）
 *
 * 约束（ORRIX CC-3）：
 *   - 禁止爬虫与批量加好友：仅接受「已批准 source」，MVP 上限 20 条
 *   - 可解释评分：分数 / 理由 / 风险标签 / 证据引用 / 模型版本
 *   - 去重 + 字段最小化 + 来源证据
 *
 * 本文件为纯函数（零 DB / 零副作用），单元测试无需 Prisma。
 */
import { z } from "zod"

/** MVP 单次导入上限（ORRIX §2.2 maxProspects） */
export const MAX_PROSPECT_IMPORT = 20

/** 已批准数据源（MVP 仅 CSV + 测试 source；禁止爬虫类 source） */
export const APPROVED_PROSPECT_SOURCES = ["csv-upload", "test-source"] as const
export type ApprovedProspectSource = (typeof APPROVED_PROSPECT_SOURCES)[number]

/** 线索原始输入（导入前） */
export const ProspectRawSchema = z.object({
  companyName: z.string().min(1),
  country: z.string().optional(),
  contactEmail: z.string().optional(),
  contactName: z.string().optional(),
  source: z.string(),
  sourceEvidenceRefs: z.array(z.string()).default([]),
})
export type ProspectRaw = z.infer<typeof ProspectRawSchema>

/** 导入请求输入 */
export const ProspectImportInputSchema = z.object({
  source: z.string().min(1),
  sourcePolicyId: z.string().min(1, "sourcePolicyId 必填：仅已批准数据源"),
  evidenceRefs: z.array(z.string().min(1)).min(1, "evidenceRefs 至少 1 条（来源证据）"),
  prospects: z.array(ProspectRawSchema).min(1).max(MAX_PROSPECT_IMPORT),
})
export type ProspectImportInput = z.infer<typeof ProspectImportInputSchema>

export interface ImportValidationResult {
  ok: boolean
  error?: string
}

/**
 * 校验导入输入。
 * 负路径门禁（CC-3）：
 *   - 无 evidence → 拒绝
 *   - 超过 20 条 → 拒绝
 *   - 未批准 source → 拒绝（禁止爬虫）
 */
export function validateProspectImport(
  input: ProspectImportInput,
  opts?: { approvedSources?: readonly string[] },
): ImportValidationResult {
  const approved = opts?.approvedSources ?? APPROVED_PROSPECT_SOURCES
  if (!approved.includes(input.source)) {
    return { ok: false, error: `source "${input.source}" 未获批准（禁止爬虫与批量加好友）` }
  }
  if (input.evidenceRefs.length === 0) {
    return { ok: false, error: "evidenceRefs 为空：来源证据缺失即拒绝" }
  }
  if (input.prospects.length > MAX_PROSPECT_IMPORT) {
    return { ok: false, error: `prospects 超过上限 ${MAX_PROSPECT_IMPORT} 条` }
  }
  return { ok: true }
}

/** 去重归一化键：公司名（小写去空白）+ 国家 */
export function normalizeProspectKey(p: { companyName: string; country?: string }): string {
  const name = p.companyName.trim().toLowerCase().replace(/\s+/g, " ")
  const country = (p.country ?? "").trim().toUpperCase()
  return `${name}::${country}`
}

/** 去重：保留首条，返回 (去重后列表, 重复键列表) */
export function dedupeProspects<T extends { companyName: string; country?: string }>(
  prospects: T[],
  existingKeys: Set<string> = new Set(),
): { unique: T[]; duplicates: string[] } {
  const seen = new Set(existingKeys)
  const unique: T[] = []
  const duplicates: string[] = []
  for (const p of prospects) {
    const key = normalizeProspectKey(p)
    if (seen.has(key)) {
      duplicates.push(key)
    } else {
      seen.add(key)
      unique.push(p)
    }
  }
  return { unique, duplicates }
}

/** 字段最小化：仅保留合规必需字段（丢弃 contactEmail 之外的冗余） */
export const MINIMIZED_PROSPECT_FIELDS = [
  "companyName",
  "country",
  "contactEmail",
  "contactName",
  "source",
  "sourceEvidenceRefs",
] as const

export function minimizeProspectFields(p: ProspectRaw): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of MINIMIZED_PROSPECT_FIELDS) {
    if (p[k as keyof ProspectRaw] !== undefined) {
      out[k] = p[k as keyof ProspectRaw]
    }
  }
  return out
}

// ─── 可解释评分 ─────────────────────────────────────────────

export interface IcpScoringContext {
  icp: {
    countries: string[]
    jobTitles: string[]
    industry?: string
  }
  modelVersion: string
}

export interface ExplainableScore {
  score: number // 0-100
  reasoning: string
  riskTags: string[]
  evidenceRefs: string[]
  modelVersion: string
}

/**
 * 确定性可解释评分（CC-3 结构；真实 LLM 评分在 CC-4+ skill）。
 * 分数基于：国家匹配（40）+ 岗位匹配（40）+ 证据锚定（20）。
 * 风险标签：非 ICP 国家标记 'country-mismatch'。
 */
export function scoreAgainstIcp(
  prospect: ProspectRaw,
  ctx: IcpScoringContext,
): ExplainableScore {
  let score = 0
  const reasons: string[] = []
  const riskTags: string[] = []

  const country = (prospect.country ?? "").toUpperCase()
  const countryMatch = ctx.icp.countries.map((c) => c.toUpperCase()).includes(country)
  if (countryMatch) {
    score += 40
    reasons.push(`国家 ${country} 命中 ICP 目标市场`)
  } else {
    score += 10
    riskTags.push("country-mismatch")
    reasons.push(`国家 ${country || "未知"} 不在 ICP 目标市场`)
  }

  const titleHit = (prospect.contactName ?? "").toLowerCase()
  const jobMatch = ctx.icp.jobTitles.some((t) => titleHit.includes(t.toLowerCase()))
  if (jobMatch) {
    score += 40
    reasons.push("岗位命中 ICP")
  } else {
    reasons.push("岗位未命中 ICP")
  }

  const evidenceAnchored = prospect.sourceEvidenceRefs.length > 0
  if (evidenceAnchored) {
    score += 20
    reasons.push(`有 ${prospect.sourceEvidenceRefs.length} 条来源证据`)
  } else {
    reasons.push("无来源证据")
  }

  return {
    score: Math.min(100, score),
    reasoning: reasons.join("；"),
    riskTags,
    evidenceRefs: prospect.sourceEvidenceRefs,
    modelVersion: ctx.modelVersion,
  }
}

// ══════════════════════════════════════════════════════════════
// 外展草稿 + 压制名单 + diff（CC-4）
// ══════════════════════════════════════════════════════════════

/**
 * 压制名单检查：收件人命中压制名单即拒绝发送（CC-4 硬约束）。
 * 匹配规则：邮箱精确匹配（大小写不敏感）+ 域名匹配（@domain）。
 */
export function checkSuppression(
  recipient: string,
  suppressionList: string[],
): { suppressed: boolean; reason?: string } {
  const email = recipient.trim().toLowerCase()
  for (const entry of suppressionList) {
    const e = entry.trim().toLowerCase()
    if (!e) continue
    if (e === email) return { suppressed: true, reason: `收件人 ${recipient} 命中压制名单（精确匹配）` }
    if (e.startsWith("@") && email.endsWith(e)) {
      return { suppressed: true, reason: `收件人 ${recipient} 命中压制域名 ${e}` }
    }
  }
  return { suppressed: false }
}

export interface OutreachDraftInput {
  companyName: string
  contactName?: string
  icpName: string
  evidenceRefs: string[]
  /** 产品/卖点片段（可选，用于个性化） */
  sellingPoints?: string[]
}

export interface OutreachDraftResult {
  subject: string
  body: string
  /** 引用的事实证据编号（如 [1][2]） */
  citations: string[]
}

/**
 * 生成证据锚定的外展草稿（确定性模板，CC-4；真实 LLM 草稿在 CC-5 接 skill）。
 * 每条事实主张必须挂 evidenceRef 引用（citation）。
 */
export function generateOutreachDraft(input: OutreachDraftInput): OutreachDraftResult {
  const company = input.companyName
  const contact = input.contactName || "您好"
  const icp = input.icpName
  const points = (input.sellingPoints ?? []).slice(0, 3)
  const citations = input.evidenceRefs.map((_, i) => `[${i + 1}]`)

  const evidenceSection =
    input.evidenceRefs.length > 0
      ? `\n\n依据已核实的来源${citations.join("")}，我们认为 ${company} 与「${icp}」画像高度匹配。`
      : ""

  const pointsSection =
    points.length > 0
      ? `\n\n我们重点推荐以下方面：${points.map((p, i) => `(${i + 1}) ${p}`).join("；")}。`
      : ""

  const body = [
    `${contact}，`,
    ``,
    `我们是专注外贸增长的企业服务团队。注意到 ${company} 近期在采购/供应链方面的动态，`,
    `结合我们的目标客户画像「${icp}」，冒昧联系您。`,
    evidenceSection,
    pointsSection,
    ``,
    `如您愿意进一步了解，我们可提供一份定制化的初步方案。期待您的回复。`,
  ].filter((s) => s !== "").join("\n")

  return {
    subject: `Re: ${company} 采购合作`,
    body,
    citations,
  }
}

/**
 * 计算 AI 原文 vs 人工修改的差异（简单行级 diff，用于可审计版本）。
 * 返回统一 diff 格式片段（`- ` 删除 / `+ ` 新增）。
 */
export function computeDraftDiff(aiVersion: string, humanEdited: string): string {
  if (aiVersion === humanEdited) return ""
  const aiLines = aiVersion.split("\n")
  const humanLines = humanEdited.split("\n")
  const aiSet = new Set(aiLines)
  const humanSet = new Set(humanLines)
  const diff: string[] = []
  for (const line of aiLines) {
    if (!humanSet.has(line)) diff.push(`- ${line}`)
  }
  for (const line of humanLines) {
    if (!aiSet.has(line)) diff.push(`+ ${line}`)
  }
  return diff.join("\n")
}

