/**
 * Growth Pack 爆款参考库聚合服务（阶段 2.2）——数据摄入 + 热度定时刷新
 *
 * 设计（对标 oumomo 爆款库）：
 *   - 摄入：批量清洗（normalizeHotReference）→ 按去重键（workspace+platform+videoId）
 *     upsert 热度快照；无效条目收集到 skipped 不中断整批
 *   - 复刻指标保护：replicaCount / replicaSuccessCount 不被热度快照覆盖（2.5 回填）
 *   - Provider 抽象：生产接平台 API（TikTok Research API 等，待凭证接入），
 *     开发环境 SIMULATED provider 确定性生成样本（ADR-001 D6）
 *   - 热度刷新：trendScore 随时间衰减，由 cron 定期重算（近 N 天窗口）
 *
 * 域：apps/web 集成层。清洗/标准化/热度分纯逻辑在 @hermesclaw/industry-pack-sdk。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { HotReferenceRaw, NormalizedHotReference } from "./pack-contract-types"

/** 单批摄入上限（防超大 payload 拖垮逐条 upsert） */
export const MAX_HOT_REFERENCE_INGEST = 200

/** 热度刷新回看窗口（天）：仅刷新近期采集的记录 */
export const HOT_REFERENCE_REFRESH_WINDOW_DAYS = 30

/** 单次热度刷新上限 */
export const MAX_HOT_REFERENCE_REFRESH = 1000

export type HotReferenceIngestSource = "MANUAL" | "SIMULATED" | "PROVIDER"

/** 平台数据源抽象：生产实现接真实平台 API */
export interface HotReferenceProvider {
  id: string
  fetchHotVideos(params: {
    region?: string
    category?: string
    limit: number
  }): Promise<HotReferenceRaw[]>
}

const SIM_CATEGORIES = ["cleaning", "kitchen", "tools", "general"]
const SIM_HOOKS = ["反常识开场", "数据冲击", "痛点直击", "悬念反转", "对比测评"]
const SIM_CREATORS = ["@cleanhacks", "@kitchengear", "@toolstest", "@dailyfix"]

/**
 * SIMULATED provider（开发环境）：确定性生成样本数据。
 * videoId 由 platform+seq 决定 → 重复摄入走 update，不堆积重复记录。
 */
export function createSimulatedProvider(): HotReferenceProvider {
  return {
    id: "simulated",
    async fetchHotVideos({ region = "US", category, limit }) {
      const content = await loadGrowthContent()
      const cat = category && SIM_CATEGORIES.includes(category) ? category : undefined
      const items: HotReferenceRaw[] = []
      for (let i = 0; i < limit; i++) {
        const platform = content.HOT_REFERENCE_PLATFORMS[i % content.HOT_REFERENCE_PLATFORMS.length]
        const seq = i + 1
        const c = cat ?? SIM_CATEGORIES[i % SIM_CATEGORIES.length]
        // 确定性伪随机（避免引入随机源导致测试不稳定）
        const r = (n: number, mod: number) => (seq * n + 13) % mod
        const views = 100_000 + r(37, 90) * 100_000 // 10w ~ 910w
        const likes = views * (0.03 + r(11, 5) / 100) // 3% ~ 7%
        const comments = Math.floor(likes * 0.08)
        const shares = Math.floor(likes * 0.12)
        const ageHours = r(17, 24 * 14) // 0 ~ 14 天内发布
        const creator = SIM_CREATORS[i % SIM_CREATORS.length]
        const hook = SIM_HOOKS[r(7, SIM_HOOKS.length)]
        const seed = `${platform}${seq}`
        items.push({
          platform,
          videoId: `sim${platform.toLowerCase().replace(/_/g, "")}${seq}`,
          sourceUrl:
            platform === "TIKTOK"
              ? `https://www.tiktok.com/${creator}/video/7300000000000000${String(seq).padStart(3, "0")}`
              : platform === "YOUTUBE_SHORTS"
                ? `https://www.youtube.com/shorts/simyt${seq}`
                : `https://www.instagram.com/reel/simig${seq}`,
          title: `${c} | ${hook}：这条 ${seq} 号样本演示爆款结构`,
          creatorHandle: creator,
          region,
          category: c,
          locale: "en",
          hookType: hook,
          durationSec: 15 + r(3, 45),
          publishedAt: new Date(Date.now() - ageHours * 3_600_000).toISOString(),
          views: String(views),
          likes: String(Math.floor(likes)),
          comments: String(comments),
          shares: String(shares),
          metadata: { simulated: true },
          intro: `用「${hook}」打开认知缺口，瞬间抓住目标受众注意力，紧接着切入产品使用场景的真实演示，转化顺理成章。`,
          scenario: `非常适合${c}品类、主打高互动、能瞬间吸引注意力的小物，以及希望快速建立信任感的新品推广。`,
          promptHint: `请输入产品信息、卖点、价格及想要修改的内容，AI 会基于「${hook}」结构生成新的带货视频。`,
          credits: 60 + r(11, 40),
        })
      }
      return items
    },
  }
}

function toDbData(n: NormalizedHotReference, capturedAt: Date) {
  return {
    sourceUrl: n.sourceUrl,
    title: n.title,
    creatorHandle: n.creatorHandle ?? null,
    region: n.region,
    category: n.category,
    locale: n.locale,
    hookType: n.hookType ?? null,
    durationSec: n.durationSec ?? null,
    publishedAt: n.publishedAt ? new Date(n.publishedAt) : null,
    capturedAt,
    views: n.views,
    likes: n.likes,
    comments: n.comments,
    shares: n.shares,
    engagementRate: n.engagementRate,
    trendScore: n.trendScore,
    metadata: (n.metadata ?? {}) as Prisma.InputJsonValue,
    coverUrl: n.coverUrl ?? null,
    videoUrl: n.videoUrl ?? null,
    intro: n.intro ?? null,
    scenario: n.scenario ?? null,
    promptHint: n.promptHint ?? null,
    credits: n.credits ?? 75,
  }
}

/**
 * 批量摄入：清洗 → 批内去重 → 按去重键 upsert。
 * 已有记录仅更新热度快照（复刻指标不动）；无效条目进 skipped 不中断。
 */
export async function ingestHotReferences(
  workspaceId: string,
  actor: string,
  input: { items: HotReferenceRaw[]; source: HotReferenceIngestSource },
) {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error("摄入列表为空：items[] 至少 1 条")
  }
  if (input.items.length > MAX_HOT_REFERENCE_INGEST) {
    throw new Error(`单批摄入上限 ${MAX_HOT_REFERENCE_INGEST} 条（当前 ${input.items.length}）`)
  }

  const content = await loadGrowthContent()
  const now = new Date()
  const skipped: Array<{ platform?: string; videoId?: string; reason: string }> = []
  const normalized: NormalizedHotReference[] = []

  input.items.forEach((raw) => {
    const r = content.normalizeHotReference(raw, now)
    if (r.ok) normalized.push(r.value)
    else skipped.push({ platform: raw.platform, reason: r.reason })
  })

  // 批内去重：同 platform+videoId 保留首条
  const seen = new Set<string>()
  const deduped = normalized.filter((n) => {
    const key = `${n.platform}:${n.videoId}`
    if (seen.has(key)) {
      skipped.push({ platform: n.platform, videoId: n.videoId, reason: "批内重复（保留首条）" })
      return false
    }
    seen.add(key)
    return true
  })

  if (deduped.length === 0) {
    return { created: 0, updated: 0, skipped, total: input.items.length }
  }

  const existing = await prisma.hotReferenceVideo.findMany({
    where: {
      workspaceId,
      OR: deduped.map((n) => ({ platform: n.platform, videoId: n.videoId })),
    },
    select: { platform: true, videoId: true },
  })
  const existingKeys = new Set(existing.map((e) => `${e.platform}:${e.videoId}`))

  let created = 0
  let updated = 0
  for (const n of deduped) {
    const isExisting = existingKeys.has(`${n.platform}:${n.videoId}`)
    if (isExisting) {
      await prisma.hotReferenceVideo.update({
        where: {
          workspaceId_platform_videoId: {
            workspaceId,
            platform: n.platform,
            videoId: n.videoId,
          },
        },
        data: toDbData(n, now),
      })
      updated++
    } else {
      await prisma.hotReferenceVideo.create({
        data: {
          id: `hrv-${crypto.randomUUID()}`,
          workspaceId,
          platform: n.platform,
          videoId: n.videoId,
          ...toDbData(n, now),
        },
      })
      created++
    }
  }

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "hot-reference-video",
    targetId: `${workspaceId}:hot-reference-batch`,
    detail: `爆款库数据摄入（${input.source}）：新增 ${created} / 更新 ${updated} / 跳过 ${skipped.length}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { source: input.source, created, updated, skippedCount: skipped.length },
  })

  return { created, updated, skipped, total: input.items.length }
}

/**
 * 热度定时刷新：重算近 N 天窗口内记录的 trendScore（时间衰减）与 engagementRate。
 * 由 /api/cron/hot-reference-refresh 调用。
 */
export async function refreshHotReferenceMetrics(now: Date = new Date()) {
  const since = new Date(now.getTime() - HOT_REFERENCE_REFRESH_WINDOW_DAYS * 86_400_000)
  const records = await prisma.hotReferenceVideo.findMany({
    where: { capturedAt: { gte: since } },
    select: {
      id: true,
      views: true,
      likes: true,
      comments: true,
      shares: true,
      publishedAt: true,
    },
    take: MAX_HOT_REFERENCE_REFRESH,
  })

  let refreshed = 0
  const zero = BigInt(0)
  const content = await loadGrowthContent()
  for (const r of records) {
    const engagementRate =
      r.views > zero
        ? Number(((r.likes + r.comments + r.shares) * BigInt(10000)) / r.views) / 10000
        : 0
    const trendScore = content.computeTrendScore({
      views: r.views,
      likes: r.likes,
      comments: r.comments,
      shares: r.shares,
      publishedAt: r.publishedAt?.toISOString(),
      now,
    })
    await prisma.hotReferenceVideo.update({
      where: { id: r.id },
      data: { trendScore, engagementRate },
    })
    refreshed++
  }

  return { refreshed, windowDays: HOT_REFERENCE_REFRESH_WINDOW_DAYS, scanned: records.length }
}

// ──────────────────────────────────────────────────────────────
// 浏览查询（阶段 2.3：6 维筛选 + 排序 + 分页）
// 维度：platform / region / category / hookType / capturedAt（时间窗）/ views（热度门槛）
// ──────────────────────────────────────────────────────────────

export type HotReferenceSortField =
  | "trendScore"
  | "views"
  | "capturedAt"
  | "engagementRate"
  | "publishedAt"

export const HOT_REFERENCE_SORT_FIELDS: readonly HotReferenceSortField[] = [
  "trendScore",
  "views",
  "capturedAt",
  "engagementRate",
  "publishedAt",
] as const

export const DEFAULT_LIBRARY_PAGE_SIZE = 24
export const MAX_LIBRARY_PAGE_SIZE = 60

export interface HotReferenceListQuery {
  platform?: string
  region?: string
  category?: string
  hookType?: string
  /** capturedAt 时间窗（天）；缺省不限 */
  windowDays?: number
  /** 热度门槛：views >= minViews */
  minViews?: number
  sort?: string
  order?: string
  page?: number
  pageSize?: number
}

/** BigInt 计数序列化为 string（JSON 安全，前端格式化展示） */
function serializeHotReference(
  r: Prisma.HotReferenceVideoGetPayload<Record<string, never>>,
) {
  return {
    id: r.id,
    platform: r.platform,
    videoId: r.videoId,
    sourceUrl: r.sourceUrl,
    title: r.title,
    creatorHandle: r.creatorHandle,
    region: r.region,
    category: r.category,
    locale: r.locale,
    hookType: r.hookType,
    durationSec: r.durationSec,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    capturedAt: r.capturedAt.toISOString(),
    views: r.views.toString(),
    likes: r.likes.toString(),
    comments: r.comments.toString(),
    shares: r.shares.toString(),
    engagementRate: r.engagementRate,
    trendScore: r.trendScore,
    replicaCount: r.replicaCount,
    replicaSuccessCount: r.replicaSuccessCount,
    metadata: r.metadata,
    coverUrl: r.coverUrl,
    videoUrl: r.videoUrl,
    videoArchiveStatus: r.videoArchiveStatus,
    videoArchiveError: r.videoArchiveError,
    intro: r.intro,
    scenario: r.scenario,
    promptHint: r.promptHint,
    credits: r.credits,
  }
}

export type HotReferenceListItem = ReturnType<typeof serializeHotReference>

export async function listHotReferences(workspaceId: string, q: HotReferenceListQuery) {
  const where: Prisma.HotReferenceVideoWhereInput = { workspaceId }

  if (q.platform) {
    const platform = q.platform.trim().toUpperCase()
    const content = await loadGrowthContent()
    if (content.HOT_REFERENCE_PLATFORMS.includes(platform as never)) where.platform = platform
  }
  if (q.region?.trim()) where.region = q.region.trim().toUpperCase()
  if (q.category?.trim()) where.category = q.category.trim().toLowerCase()
  if (q.hookType?.trim()) where.hookType = q.hookType.trim()
  if (q.windowDays && q.windowDays > 0) {
    where.capturedAt = { gte: new Date(Date.now() - q.windowDays * 86_400_000) }
  }
  if (q.minViews && q.minViews > 0) {
    where.views = { gte: BigInt(Math.floor(q.minViews)) }
  }

  const sort = (HOT_REFERENCE_SORT_FIELDS as readonly string[]).includes(q.sort ?? "")
    ? (q.sort as HotReferenceSortField)
    : "trendScore"
  const order = q.order === "asc" ? ("asc" as const) : ("desc" as const)
  const page = Math.max(1, Math.floor(Number(q.page) || 1))
  const pageSize = Math.min(
    MAX_LIBRARY_PAGE_SIZE,
    Math.max(1, Math.floor(Number(q.pageSize) || DEFAULT_LIBRARY_PAGE_SIZE)),
  )

  const [total, rows] = await Promise.all([
    prisma.hotReferenceVideo.count({ where }),
    prisma.hotReferenceVideo.findMany({
      where,
      orderBy: { [sort]: order },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ])

  return { total, page, pageSize, items: rows.map(serializeHotReference) }
}

// ──────────────────────────────────────────────────────────────
// 复刻热度回填（阶段 2.5）：replicaCount（发起）/ replicaSuccessCount（成片达标）
// ──────────────────────────────────────────────────────────────

export type ReplicaOutcome = "initiated" | "succeeded"

/**
 * 记录复刻结果回填爆款库：
 *   - initiated：一键复刻发起（replicaCount +1，热度参考）
 *   - succeeded：成片审批通过（replicaSuccessCount +1，发起时已计数）
 */
export async function recordReplicaOutcome(
  workspaceId: string,
  actor: string,
  input: { platform: string; videoId: string; outcome: ReplicaOutcome },
) {
  const existing = await prisma.hotReferenceVideo.findUnique({
    where: {
      workspaceId_platform_videoId: {
        workspaceId,
        platform: input.platform,
        videoId: input.videoId,
      },
    },
    select: { id: true, replicaCount: true, replicaSuccessCount: true },
  })
  if (!existing) {
    return { ok: false as const, reason: "爆款记录不存在（可能已被清理）" }
  }

  const data =
    input.outcome === "initiated"
      ? { replicaCount: { increment: 1 } }
      : { replicaSuccessCount: { increment: 1 } }

  const updated = await prisma.hotReferenceVideo.update({
    where: { id: existing.id },
    data,
    select: { replicaCount: true, replicaSuccessCount: true },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "hot-reference-video",
    targetId: existing.id,
    detail: `复刻回填（${input.outcome}）：累计发起 ${updated.replicaCount} / 成功 ${updated.replicaSuccessCount}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { outcome: input.outcome, platform: input.platform, videoId: input.videoId },
  })

  return {
    ok: true as const,
    replicaCount: updated.replicaCount,
    replicaSuccessCount: updated.replicaSuccessCount,
  }
}

/** 删除爆款记录（无法归档/失效时清理） */
export async function deleteHotReference(workspaceId: string, id: string) {
  const rec = await prisma.hotReferenceVideo.findFirst({ where: { id, workspaceId } });
  if (!rec) throw new Error(`记录不存在或跨租户：${id}`);
  await prisma.hotReferenceVideo.delete({ where: { id } });
  await writeAuditLog({
    actor: "system",
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "hot-reference-video",
    targetId: id,
    detail: `删除爆款记录（${rec.platform}/${rec.videoId}）`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { platform: rec.platform, videoId: rec.videoId },
  });
  return { id };
}
