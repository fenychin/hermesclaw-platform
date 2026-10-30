/**
 * 模型用量服务（Model Usage Service）
 *
 * —— 用量管理页（/settings/usage）的真实数据源：
 *    1. recordModelUsage：把 provider 返回的真实 token usage 落库
 *       （ModelUsageRecord，一次 LLM 调用一行）。
 *    2. 计费表：按模型家族折算积分（credits / 1M tokens）。
 *    3. 查询聚合：总量 / 按模型 / 按天 / 明细，供 GET /api/usage 使用。
 *
 * 落库失败绝不阻断主流程（fire-and-forget + catch）。
 */
import { prisma } from "@/lib/prisma"

// ─── 会员价格反推的积分换算（token 用量 ≈ 会员价格）──────────────────
// 思路：以官方套餐“月价 ÷ 月赠积分”得到每个积分的现金价值 creditCnyValue
// （1 积分 = X 元）。模型真实 token 成本（¥/1M）除以 creditCnyValue，
// 即得到“按会员价格口径”换算出的积分消耗，保证套餐越贵、单积分越值钱。

/** 模型家族真实现金成本（元 / 1M tokens），用于把 token 折算回人民币 */
const MODEL_CNY_RATES: Array<{
  pattern: RegExp
  input: number
  output: number
}> = [
  { pattern: /^claude-(fable|opus)/i, input: 60, output: 300 },
  { pattern: /^claude-sonnet/i, input: 30, output: 150 },
  { pattern: /^claude-haiku/i, input: 12, output: 60 },
  { pattern: /^gemini-.*pro/i, input: 15, output: 45 },
  { pattern: /^gemini-.*flash/i, input: 2, output: 8 },
  { pattern: /^gpt-/i, input: 15, output: 40 },
  { pattern: /^deepseek-.*(reasoner|pro)/i, input: 4, output: 16 },
  { pattern: /^deepseek-/i, input: 2, output: 6 },
  { pattern: /^glm-/i, input: 5, output: 10 },
  { pattern: /^kimi-/i, input: 8, output: 20 },
  { pattern: /^minimax/i, input: 3, output: 8 },
]

/** 未匹配模型的兜底现金费率（元 / 1M tokens） */
const DEFAULT_CNY_RATE = { input: 12, output: 30 }

/** 按模型家族取真实现金成本（元 / 1M tokens） */
function getModelCnyRate(model: string): { input: number; output: number } {
  for (const rate of MODEL_CNY_RATES) {
    if (rate.pattern.test(model)) return { input: rate.input, output: rate.output }
  }
  return DEFAULT_CNY_RATE
}

/**
 * 每个积分的现金价值（元）。
 * 以“企业专属会员”为基准反推：月价 7000 元 ÷ 700,000 积分 = 0.01 元/积分。
 * 若套餐目录更新，直接跟随 PLAN_PRICES / PLAN_MONTHLY_CREDITS 变化。
 */
export function getCreditCnyValue(): number {
  const price = PLAN_PRICES.enterprise?.cny ?? 100
  const credits = PLAN_MONTHLY_CREDITS.enterprise ?? 100_000
  return price / credits
}

/**
 * 按会员价格反推的 token → 积分换算。
 * 积分 = (输入 token/1M × 输入费率 + 输出 token/1M × 输出费率) ÷ creditCnyValue
 */
export function computeModelCreditsFromPrice(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const rate = getModelCnyRate(model)
  const cnyCost = (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output
  const credits = cnyCost / getCreditCnyValue()
  return Math.round(credits * 100) / 100
}

// ─── 落库 ────────────────────────────────────────────────────────────

export interface RecordModelUsageInput {
  workspaceId?: string
  userId?: string
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  product?: string
  source?: string
  latencyMs?: number
  /** A4 引用键（P1 治理闭环）：邀约归因，有值即写（docs/invite-governance-closure-hardening.md） */
  campaignId?: string
  bindingId?: string
}

/** 单次 LLM 调用落库（非阻塞，失败仅告警） */
export function recordModelUsage(entry: RecordModelUsageInput): void {
  // 无工作区归属（如系统启动期 / 纯工具调用）不落库，仅保留内存统计
  if (!entry.workspaceId) return
  if (entry.inputTokens <= 0 && entry.outputTokens <= 0) return

  // 提取局部常量，保留外层收窄（事务闭包内不再重新推断为可选）
  const workspaceId = entry.workspaceId
  const userId = entry.userId
  const totalTokens = entry.inputTokens + entry.outputTokens
  const creditsUsed = computeModelCreditsFromPrice(entry.model, entry.inputTokens, entry.outputTokens)

  // 订阅/积分联动：一次事务内同时写“用量记录”与“积分扣减流水”。
  // - 用量记录（modelUsageRecord）：用量页“本期消耗 / 按天 / 明细”的数据源；
  // - 积分扣减（creditLedger，type=usage）：使「总可用积分」（getCreditBalance）
  //   随模型调用真实下降，与用量页本期消耗同上源一致，订阅管理页余额同步。
  void (async () => {
    // A4 归因键补全（2026-10-25）：调用方未显式传 campaignId/bindingId 时，
    // 按 (userId, workspaceId) 反查 TESTER 绑定补全 —— 使邀约治理闭环的
    // 账户用量 / 使用轨迹获得按 campaign 真实归因的用量数据（此前仅 seed
    // 演示数据带键，生产链路全部为空，只能靠 (userId, workspaceId) 兜底）。
    let campaignId = entry.campaignId
    let bindingId = entry.bindingId
    if (!campaignId && userId) {
      const inferred = await resolveInviteAttribution(userId, workspaceId)
      campaignId = campaignId ?? inferred?.campaignId
      bindingId = bindingId ?? inferred?.bindingId
    }

    return prisma.$transaction(async (tx) => {
      const record = await tx.modelUsageRecord.create({
        data: {
          workspaceId,
          ...(userId ? { userId } : {}),
          provider: entry.provider,
          model: entry.model,
          product: entry.product ?? "Chat",
          ...(entry.source ? { source: entry.source } : {}),
          inputTokens: entry.inputTokens,
          outputTokens: entry.outputTokens,
          totalTokens,
          creditsUsed,
          ...(typeof entry.latencyMs === "number" ? { latencyMs: entry.latencyMs } : {}),
          ...(campaignId ? { campaignId } : {}),
          ...(bindingId ? { bindingId } : {}),
        },
      })

      // 仅有归属用户且确已产生积分的调用才扣减余额（避免 0 值流水）
      if (userId && creditsUsed > 0) {
        await tx.creditLedger.create({
          data: {
            userId,
            workspaceId,
            amount: -creditsUsed,
            type: "usage",
            description: `模型调用 · ${entry.model}`,
            referenceId: record.id,
          },
        })
      }

      return record
    })
  })()
    .catch((err: unknown) => {
      console.error("[model-usage] 用量落库失败（不影响主流程）", {
        model: entry.model,
        error: err instanceof Error ? err.message : String(err),
      })
    })
}

// ─── A4 归因键反查（TTL 缓存）────────────────────────────────────────

const ATTRIBUTION_CACHE_TTL_MS = 5 * 60_000
const ATTRIBUTION_CACHE_MAX = 2_000
const attributionCache = new Map<
  string,
  { campaignId: string; bindingId: string } | null
>()

/**
 * 按 (userId, workspaceId) 反查邀约归因（TESTER 绑定）。
 * 优先 ACTIVE 绑定、其次最新绑定；查询失败返回 null（不阻断落库主链路）。
 */
async function resolveInviteAttribution(
  userId: string,
  workspaceId: string,
): Promise<{ campaignId: string; bindingId: string } | null> {
  const key = `${userId}:${workspaceId}`
  if (attributionCache.has(key)) return attributionCache.get(key) ?? null
  try {
    const binding = await prisma.testerWorkspaceBinding.findFirst({
      where: { userId, workspaceId },
      orderBy: [{ status: "asc" }, { boundAt: "desc" }],
      select: { bindingId: true, campaignId: true },
    })
    const value = binding
      ? { campaignId: binding.campaignId, bindingId: binding.bindingId }
      : null
    if (attributionCache.size >= ATTRIBUTION_CACHE_MAX) attributionCache.clear()
    attributionCache.set(key, value)
    return value
  } catch {
    return null
  }
}

// ─── 时间范围（Asia/Shanghai，+8 固定偏移，服务端与用户时区一致）─────

const CST_OFFSET_MS = 8 * 60 * 60 * 1000

/** 按北京时间把某时刻折算为 YYYY-MM-DD 日键（跨端唯一日键口径，billing/usage 复用） */
export function dayKeyCST(date: Date): string {
  return new Date(date.getTime() + CST_OFFSET_MS).toISOString().slice(0, 10)
}

/** 北京时间某日 00:00 对应的 UTC 时间 */
export function cstDayStart(day: string): Date {
  return new Date(new Date(`${day}T00:00:00.000Z`).getTime() - CST_OFFSET_MS)
}

function cstTodayKey(now = new Date()): string {
  return dayKeyCST(now)
}

export interface UsageRange {
  from: Date
  to: Date
  /** 天数（含首尾） */
  days: number
}

export function resolveUsageRange(range?: string, fromStr?: string, toStr?: string): UsageRange {
  const today = cstTodayKey()
  if (range === "custom" && fromStr && toStr) {
    const from = cstDayStart(fromStr)
    const to = cstDayStart(toStr)
    to.setUTCDate(to.getUTCDate() + 1) // 含 to 当天（次日零点前）
    const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86_400_000))
    return { from, to, days }
  }
  const back = range === "today" ? 0 : range === "30d" ? 29 : 6
  const fromDay = new Date(`${today}T00:00:00.000Z`)
  fromDay.setUTCDate(fromDay.getUTCDate() - back)
  const from = new Date(fromDay.getTime() - CST_OFFSET_MS)
  const to = new Date(from.getTime() + (back + 1) * 86_400_000)
  return { from, to, days: back + 1 }
}

// ─── 查询聚合 ────────────────────────────────────────────────────────

export interface UsageTotals {
  calls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  creditsUsed: number
}

export interface UsageDetailRow {
  id: string
  createdAt: string
  product: string
  source: string | null
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  creditsUsed: number
}

export interface ModelUsageBreakdown {
  model: string
  provider: string
  calls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  creditsUsed: number
}

export interface DailyUsagePoint {
  day: string
  calls: number
  totalTokens: number
  creditsUsed: number
}

export interface UsagePageData {
  totals: UsageTotals
  byModel: ModelUsageBreakdown[]
  byDay: DailyUsagePoint[]
  details: UsageDetailRow[]
}

export async function getModelUsagePageData(
  workspaceId: string,
  range: UsageRange,
  detailLimit = 200,
): Promise<UsagePageData> {
  const where = { workspaceId, createdAt: { gte: range.from, lt: range.to } }

  const [agg, byModelGroup, rows] = await Promise.all([
    prisma.modelUsageRecord.aggregate({
      where,
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, totalTokens: true, creditsUsed: true },
    }),
    prisma.modelUsageRecord.groupBy({
      by: ["model", "provider"],
      where,
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, totalTokens: true, creditsUsed: true },
      orderBy: { _sum: { creditsUsed: "desc" } },
    }),
    prisma.modelUsageRecord.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: detailLimit,
      select: {
        id: true,
        createdAt: true,
        product: true,
        source: true,
        provider: true,
        model: true,
        inputTokens: true,
        outputTokens: true,
        totalTokens: true,
        creditsUsed: true,
      },
    }),
  ])

  const totals: UsageTotals = {
    calls: agg._count._all,
    inputTokens: agg._sum.inputTokens ?? 0,
    outputTokens: agg._sum.outputTokens ?? 0,
    totalTokens: agg._sum.totalTokens ?? 0,
    creditsUsed: Math.round((agg._sum.creditsUsed ?? 0) * 100) / 100,
  }

  const byModel: ModelUsageBreakdown[] = byModelGroup.map((g) => ({
    model: g.model,
    provider: g.provider,
    calls: g._count._all,
    inputTokens: g._sum.inputTokens ?? 0,
    outputTokens: g._sum.outputTokens ?? 0,
    totalTokens: g._sum.totalTokens ?? 0,
    creditsUsed: Math.round((g._sum.creditsUsed ?? 0) * 100) / 100,
  }))

  const dayMap = new Map<string, DailyUsagePoint>()
  for (let i = 0; i < range.days; i++) {
    const d = new Date(range.from.getTime() + CST_OFFSET_MS)
    d.setUTCDate(d.getUTCDate() + i)
    const key = d.toISOString().slice(0, 10)
    dayMap.set(key, { day: key, calls: 0, totalTokens: 0, creditsUsed: 0 })
  }
  // 按天聚合改用 SQL date_trunc 全量分组，覆盖范围内全部记录。
  // 旧实现仅对 detailLimit=200 条明细分桶，高用量工作区按天曲线会被严重低估；
  // 这里以北京时间（+8h）切日，与 DaySnapshot / 日键 dayKeyCST 口径一致。
  const dayRows = await prisma.$queryRaw<Array<{
    day: Date
    calls: bigint
    totalTokens: bigint
    creditsUsed: number
  }>>`
    SELECT
      date_trunc('day', "createdAt" + interval '8 hour') AS day,
      COUNT(*)::bigint AS calls,
      SUM("totalTokens")::bigint AS "totalTokens",
      SUM("creditsUsed")::float8 AS "creditsUsed"
    FROM "ModelUsageRecord"
    WHERE "workspaceId" = ${workspaceId}
      AND "createdAt" >= ${range.from}
      AND "createdAt" < ${range.to}
    GROUP BY day
    ORDER BY day ASC
  `
  for (const row of dayRows) {
    const key = dayKeyCST(row.day)
    const point = dayMap.get(key) ?? { day: key, calls: 0, totalTokens: 0, creditsUsed: 0 }
    point.calls = Number(row.calls)
    point.totalTokens = Number(row.totalTokens)
    point.creditsUsed = Math.round(Number(row.creditsUsed) * 100) / 100
    dayMap.set(key, point)
  }
  const byDay = Array.from(dayMap.values()).sort((a, b) => a.day.localeCompare(b.day))

  const details: UsageDetailRow[] = rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    product: r.product,
    source: r.source,
    provider: r.provider,
    model: r.model,
    inputTokens: r.inputTokens,
    outputTokens: r.outputTokens,
    totalTokens: r.totalTokens,
    creditsUsed: Math.round(r.creditsUsed * 100) / 100,
  }))

  return { totals, byModel, byDay, details }
}

// ─── 方案与积分（总可用积分 / 本期额度）──────────────────────────────

/** 各套餐每月赠送积分额度（与 Subscription.planId 对齐） */
export const PLAN_MONTHLY_CREDITS: Record<string, number> = {
  free: 1_000,
  pro: 6_000,
  pro_plus: 12_000,
  max: 30_000,
  ultra: 96_000,
  enterprise: 700_000,
}

export const PLAN_LABELS: Record<string, string> = {
  free: "免费版",
  pro: "会员 Pro",
  pro_plus: "会员 Pro+",
  max: "会员 Max",
  ultra: "会员 Ultra",
  enterprise: "企业专属会员",
}

/** 套餐一句话卖点（升级权限卡片副标题） */
export const PLAN_TAGLINE: Record<string, string> = {
  free: "基础体验，适合个人轻量使用",
  pro: "进阶能力，适合高频个人用户",
  pro_plus: "专业增强，适合重度创作场景",
  max: "高并发专属，适合团队协作",
  ultra: "旗舰算力，适合规模化生产",
  enterprise: "专属资源与私有化，适合企业级团队",
}

/** 套餐核心权益（升级权限卡片展示） */
export const PLAN_FEATURES: Record<string, string[]> = {
  free: ["每月 1,000 积分", "基础模型访问", "标准推理速度"],
  pro: ["每月 6,000 积分", "解锁 Pro 模型", "优先推理通道"],
  pro_plus: ["每月 12,000 积分", "解锁 Pro+ 模型", "更高额度上限"],
  max: ["每月 30,000 积分", "解锁 Max 模型", "专属算力保障"],
  ultra: ["每月 96,000 积分", "解锁 Ultra 模型", "专属客服支持"],
  enterprise: [
    "每月 700,000 积分",
    "全部模型无限制访问",
    "专属客户成功经理",
    "数据私有化部署",
    "SSO 团队统一管理",
  ],
}

export interface PlanSummary {
  planId: string
  label: string
  status: string
  currentPeriodStart: string | null
  currentPeriodEnd: string | null
  monthlyCredits: number
}

/** 读取工作区当前订阅（无则视为 free），供"您当前方案为 X"展示 */
export async function getCurrentPlan(workspaceId: string): Promise<PlanSummary> {
  const sub = await prisma.subscription.findFirst({
    where: { workspaceId, status: "active" },
    orderBy: { createdAt: "desc" },
  })
  const planId = sub?.planId ?? "free"
  return {
    planId,
    label: PLAN_LABELS[planId] ?? PLAN_LABELS.free,
    status: sub?.status ?? "active",
    currentPeriodStart: sub?.currentPeriodStart?.toISOString() ?? null,
    currentPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
    monthlyCredits: PLAN_MONTHLY_CREDITS[planId] ?? PLAN_MONTHLY_CREDITS.free,
  }
}

/** 总可用积分 = CreditLedger 流水净额（正=收入 / 负=消耗） */
export async function getCreditBalance(userId: string): Promise<number> {
  const result = await prisma.creditLedger.aggregate({
    where: { userId },
    _sum: { amount: true },
  })
  return result._sum.amount ?? 0
}

export interface LedgerRow {
  id: string
  amount: number
  type: string
  description: string
  createdAt: string
}

/** 最近积分流水（用量页"积分记录"区块的真实数据源） */
export async function getRecentCreditLedger(userId: string, limit = 8): Promise<LedgerRow[]> {
  const rows = await prisma.creditLedger.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, amount: true, type: true, description: true, createdAt: true },
  })
  return rows.map((r) => ({
    id: r.id,
    amount: r.amount,
    type: r.type,
    description: r.description,
    createdAt: r.createdAt.toISOString(),
  }))
}

// ─── 订阅商品目录（订阅管理页 /settings/billing，与上方套餐表同源）────

/** 订阅周期（天）——月付订阅与加量包权益有效期统一对齐 */
export const BILLING_PERIOD_DAYS = 30

/** 套餐定价（¥，连续包月；free 免费档无购买行为） */
export const PLAN_PRICES: Record<string, { cny: number; billingMode: string }> = {
  free: { cny: 0, billingMode: "" },
  pro: { cny: 99, billingMode: "连续包月" },
  pro_plus: { cny: 199, billingMode: "连续包月" },
  max: { cny: 399, billingMode: "连续包月" },
  ultra: { cny: 999, billingMode: "连续包月" },
  enterprise: { cny: 7000, billingMode: "连续包月" },
}

/** 套餐档位顺序（低 → 高），供升级面板渲染 */
export const PLAN_ORDER = ["free", "pro", "pro_plus", "max", "ultra", "enterprise"]

export interface TopupPack {
  id: string
  label: string
  credits: number
  priceCny: number
  validityDays: number
}

/** 积分加量包目录（直购入账 CreditLedger.type=purchase，余额即时生效） */
export const TOPUP_PACKS: TopupPack[] = [
  { id: "pack_5k", label: "积分加量包", credits: 5_000, priceCny: 50, validityDays: BILLING_PERIOD_DAYS },
  { id: "pack_13k", label: "积分加量包", credits: 13_000, priceCny: 120, validityDays: BILLING_PERIOD_DAYS },
  { id: "pack_35k", label: "积分加量包", credits: 35_000, priceCny: 300, validityDays: BILLING_PERIOD_DAYS },
]
