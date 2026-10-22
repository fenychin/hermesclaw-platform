/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 爆款参考库聚合服务测试（阶段 2.2）
 *
 * 覆盖（mock Prisma，清洗/热度分纯逻辑在 SDK 层已测）：
 *   1. ingestHotReferences：空列表/超上限拒绝；无效条目 skipped 不中断；
 *      已有记录 update（复刻指标不被覆盖）；新记录 create；批内去重；审计写入
 *   2. createSimulatedProvider：确定性生成 + 全部可清洗通过
 *   3. refreshHotReferenceMetrics：重算热度并 update
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({
  hotReferenceFindMany: vi.fn(),
  hotReferenceCreate: vi.fn(),
  hotReferenceUpdate: vi.fn(),
  hotReferenceCount: vi.fn(),
  hotReferenceFindUnique: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    hotReferenceVideo: {
      findMany: (...a: any[]) => mocks.hotReferenceFindMany(...a),
      create: (...a: any[]) => mocks.hotReferenceCreate(...a),
      update: (...a: any[]) => mocks.hotReferenceUpdate(...a),
      count: (...a: any[]) => mocks.hotReferenceCount(...a),
      findUnique: (...a: any[]) => mocks.hotReferenceFindUnique(...a),
    },
  },
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: any[]) => mocks.writeAuditLog(...a),
}))

import {
  ingestHotReferences,
  refreshHotReferenceMetrics,
  createSimulatedProvider,
  listHotReferences,
  recordReplicaOutcome,
  MAX_HOT_REFERENCE_INGEST,
} from "../hot-reference-service"

const validRaw = (over: Record<string, unknown> = {}) => ({
  platform: "TIKTOK",
  videoId: "7300000000000000001",
  sourceUrl: "https://www.tiktok.com/@u/video/7300000000000000001",
  title: "cleaning hack",
  views: "1.2M",
  likes: "60K",
  comments: "6K",
  shares: "3K",
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.hotReferenceFindMany.mockResolvedValue([])
  mocks.hotReferenceCreate.mockResolvedValue({})
  mocks.hotReferenceUpdate.mockResolvedValue({})
})

describe("ingestHotReferences 输入校验", () => {
  it("空列表 → 抛错", async () => {
    await expect(
      ingestHotReferences("ws-1", "u-1", { items: [], source: "MANUAL" }),
    ).rejects.toThrow(/至少 1 条/)
  })

  it(`超过单批上限（${MAX_HOT_REFERENCE_INGEST}）→ 抛错`, async () => {
    const items = Array.from({ length: MAX_HOT_REFERENCE_INGEST + 1 }, (_, i) =>
      validRaw({ videoId: `v${i}` }),
    )
    await expect(
      ingestHotReferences("ws-1", "u-1", { items, source: "MANUAL" }),
    ).rejects.toThrow(/上限/)
  })
})

describe("ingestHotReferences 批量 upsert", () => {
  it("新记录 → create（hrv- 前缀），并写审计", async () => {
    const r = await ingestHotReferences("ws-1", "u-1", { items: [validRaw()], source: "MANUAL" })
    expect(r.created).toBe(1)
    expect(r.updated).toBe(0)
    expect(mocks.hotReferenceCreate).toHaveBeenCalledTimes(1)
    const created = mocks.hotReferenceCreate.mock.calls[0][0].data
    expect(created.id).toMatch(/^hrv-/)
    expect(created.views).toBe(1_200_000n)
    expect(created.engagementRate).toBeGreaterThan(0)
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1)
    expect(mocks.writeAuditLog.mock.calls[0][0].detail).toMatch(/新增 1/)
  })

  it("已有记录 → update 热度快照，且不覆盖复刻指标（replicaCount 不在 update data）", async () => {
    mocks.hotReferenceFindMany.mockResolvedValue([
      { platform: "TIKTOK", videoId: "7300000000000000001" },
    ])
    const r = await ingestHotReferences("ws-1", "u-1", { items: [validRaw()], source: "MANUAL" })
    expect(r.created).toBe(0)
    expect(r.updated).toBe(1)
    expect(mocks.hotReferenceCreate).not.toHaveBeenCalled()
    const updateArgs = mocks.hotReferenceUpdate.mock.calls[0][0]
    expect(updateArgs.where.workspaceId_platform_videoId).toEqual({
      workspaceId: "ws-1",
      platform: "TIKTOK",
      videoId: "7300000000000000001",
    })
    expect(updateArgs.data).not.toHaveProperty("replicaCount")
    expect(updateArgs.data).not.toHaveProperty("replicaSuccessCount")
  })

  it("无效条目进 skipped 不中断整批（后续有效条目照常入库）", async () => {
    const r = await ingestHotReferences("ws-1", "u-1", {
      items: [
        validRaw({ platform: "DOUYIN" }), // 不支持的平台
        validRaw({ videoId: "7300000000000000002", title: " " }), // 空 title
        validRaw({ videoId: "7300000000000000003" }), // 有效
      ],
      source: "MANUAL",
    })
    expect(r.skipped.length).toBe(2)
    expect(r.skipped[0].reason).toMatch(/不支持的平台/)
    expect(r.skipped[1].reason).toMatch(/title/)
    expect(r.created).toBe(1)
  })

  it("批内重复（platform+videoId）保留首条，重复进 skipped", async () => {
    const dup = validRaw()
    const r = await ingestHotReferences("ws-1", "u-1", {
      items: [dup, { ...dup }],
      source: "MANUAL",
    })
    expect(r.created).toBe(1)
    expect(r.skipped.some((s) => s.reason?.includes("批内重复"))).toBe(true)
  })

  it("全部无效 → 直接返回，不查询数据库", async () => {
    const r = await ingestHotReferences("ws-1", "u-1", {
      items: [validRaw({ sourceUrl: "" })],
      source: "MANUAL",
    })
    expect(r.created).toBe(0)
    expect(mocks.hotReferenceFindMany).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
  })
})

describe("createSimulatedProvider（开发环境样本）", () => {
  it("确定性：两次生成 videoId 完全一致（重复摄入走 update 不堆积）", async () => {
    const p = createSimulatedProvider()
    const a = await p.fetchHotVideos({ limit: 9 })
    const b = await p.fetchHotVideos({ limit: 9 })
    expect(a.map((x) => x.videoId)).toEqual(b.map((x) => x.videoId))
  })

  it("生成条目全部可清洗通过（normalize ok）且三平台轮流覆盖", async () => {
    const { normalizeHotReference } = await import("@foreign-trade/growth-content")
    const p = createSimulatedProvider()
    const items = await p.fetchHotVideos({ region: "US", limit: 9 })
    expect(items).toHaveLength(9)
    const platforms = new Set(items.map((x) => x.platform))
    expect(platforms.size).toBe(3)
    for (const raw of items) {
      const r = normalizeHotReference(raw)
      expect(r.ok).toBe(true)
    }
  })

  it("指定 category 只返回该类目", async () => {
    const p = createSimulatedProvider()
    const items = await p.fetchHotVideos({ category: "kitchen", limit: 6 })
    for (const x of items) expect(x.category).toBe("kitchen")
  })
})

describe("refreshHotReferenceMetrics（热度定时刷新）", () => {
  it("窗口内记录重算 trendScore + engagementRate 并 update", async () => {
    mocks.hotReferenceFindMany.mockResolvedValue([
      {
        id: "hrv-1",
        views: 1_000_000n,
        likes: 50_000n,
        comments: 5_000n,
        shares: 3_000n,
        publishedAt: new Date("2026-08-04T00:00:00Z"),
      },
      { id: "hrv-2", views: 0n, likes: 0n, comments: 0n, shares: 0n, publishedAt: null },
    ])
    const r = await refreshHotReferenceMetrics(new Date("2026-08-18T00:00:00Z"))
    expect(r.scanned).toBe(2)
    expect(r.refreshed).toBe(2)
    expect(mocks.hotReferenceUpdate).toHaveBeenCalledTimes(2)
    const first = mocks.hotReferenceUpdate.mock.calls[0][0].data
    expect(first.engagementRate).toBeCloseTo(58000 / 1000000, 4)
    expect(first.trendScore).toBeGreaterThan(0)
    const second = mocks.hotReferenceUpdate.mock.calls[1][0].data
    expect(second.engagementRate).toBe(0)
    expect(second.trendScore).toBe(0)
  })

  it("无记录 → 0 刷新无异常", async () => {
    mocks.hotReferenceFindMany.mockResolvedValue([])
    const r = await refreshHotReferenceMetrics()
    expect(r.refreshed).toBe(0)
    expect(mocks.hotReferenceUpdate).not.toHaveBeenCalled()
  })
})

describe("listHotReferences（6 维筛选 + 排序 + 分页，阶段 2.3）", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "hrv-x", platform: "TIKTOK", videoId: "v1", sourceUrl: "https://t.co/1",
    title: "t", creatorHandle: null, region: "US", category: "general", locale: "en",
    hookType: null, durationSec: null,
    publishedAt: new Date("2026-08-10T00:00:00Z"), capturedAt: new Date("2026-08-18T00:00:00Z"),
    views: 1_000_000n, likes: 50_000n, comments: 5_000n, shares: 3_000n,
    engagementRate: 0.058, trendScore: 42.5, replicaCount: 0, replicaSuccessCount: 0,
    metadata: null,
    ...over,
  })

  beforeEach(() => {
    mocks.hotReferenceCount.mockReset().mockResolvedValue(1)
  })

  it("默认：按 trendScore 降序 + 分页参数收口（pageSize 上限 60）", async () => {
    await listHotReferences("ws-1", { sort: "trendScore", order: "desc", page: 1, pageSize: 999 })
    const args = mocks.hotReferenceFindMany.mock.calls[0][0]
    expect(args.orderBy).toEqual({ trendScore: "desc" })
    expect(args.take).toBe(60)
    expect(args.skip).toBe(0)
  })

  it("6 维筛选：platform/region/category/hookType/windowDays/minViews 全部下推 where", async () => {
    const before = Date.now()
    await listHotReferences("ws-1", {
      platform: "tiktok", region: "us", category: "Cleaning", hookType: "数据冲击",
      windowDays: 7, minViews: 500000,
    })
    const where = mocks.hotReferenceFindMany.mock.calls[0][0].where
    expect(where.platform).toBe("TIKTOK")       // 大写规范化
    expect(where.region).toBe("US")
    expect(where.category).toBe("cleaning")     // 小写规范化
    expect(where.hookType).toBe("数据冲击")
    expect(where.views).toEqual({ gte: 500000n })
    expect((where.capturedAt as any).gte.getTime()).toBeGreaterThanOrEqual(before - 7 * 86_400_000 - 1000)
  })

  it("非法 platform 与非法 sort 回退缺省（不抛错）", async () => {
    await listHotReferences("ws-1", { platform: "DOUYIN", sort: "hacked" })
    const args = mocks.hotReferenceFindMany.mock.calls[0][0]
    expect(args.where).toEqual({ workspaceId: "ws-1" }) // 非法平台被忽略
    expect(args.orderBy).toEqual({ trendScore: "desc" }) // 白名单外回退默认
  })

  it("BigInt 计数序列化为 string（JSON 安全）", async () => {
    mocks.hotReferenceFindMany.mockResolvedValue([row()])
    const r = await listHotReferences("ws-1", {})
    expect(r.items[0].views).toBe("1000000")
    expect(r.items[0].trendScore).toBe(42.5)
    expect(() => JSON.stringify(r)).not.toThrow()
    expect(r.total).toBe(1)
  })

  it("page 下限保护：page=0 → 1", async () => {
    await listHotReferences("ws-1", { page: 0 })
    expect(mocks.hotReferenceFindMany.mock.calls[0][0].skip).toBe(0)
  })
})

describe("recordReplicaOutcome（复刻热度回填，阶段 2.5）", () => {
  beforeEach(() => {
    mocks.hotReferenceFindUnique.mockReset().mockResolvedValue({
      id: "hrv-1", replicaCount: 2, replicaSuccessCount: 1,
    })
    mocks.hotReferenceUpdate.mockReset().mockResolvedValue({
      replicaCount: 3, replicaSuccessCount: 1,
    })
  })

  it("initiated → 只加 replicaCount（不动成功数）并写审计", async () => {
    const r = await recordReplicaOutcome("ws-1", "u-1", {
      platform: "TIKTOK", videoId: "v1", outcome: "initiated",
    })
    expect(r.ok).toBe(true)
    const update = mocks.hotReferenceUpdate.mock.calls[0][0]
    expect(update.data).toEqual({ replicaCount: { increment: 1 } })
    expect(update.data).not.toHaveProperty("replicaSuccessCount")
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1)
    expect(mocks.writeAuditLog.mock.calls[0][0].detail).toMatch(/发起 3/)
  })

  it("succeeded → 只加 replicaSuccessCount（发起已在点击时计数）", async () => {
    mocks.hotReferenceUpdate.mockResolvedValue({ replicaCount: 2, replicaSuccessCount: 2 })
    const r = await recordReplicaOutcome("ws-1", "u-1", {
      platform: "TIKTOK", videoId: "v1", outcome: "succeeded",
    })
    expect(r.ok).toBe(true)
    const update = mocks.hotReferenceUpdate.mock.calls[0][0]
    expect(update.data).toEqual({ replicaSuccessCount: { increment: 1 } })
    expect(update.data).not.toHaveProperty("replicaCount")
  })

  it("记录不存在 → ok:false 不抛错不写审计", async () => {
    mocks.hotReferenceFindUnique.mockResolvedValue(null)
    const r = await recordReplicaOutcome("ws-1", "u-1", {
      platform: "TIKTOK", videoId: "gone", outcome: "initiated",
    })
    expect(r.ok).toBe(false)
    expect(mocks.hotReferenceUpdate).not.toHaveBeenCalled()
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
  })
})
