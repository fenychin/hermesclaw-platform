// @vitest-environment node
/**
 * 画廊统计 API 单测（闭环批次 C：营销指引回流）
 *
 * 覆盖：
 * - performanceScores 按 attribution.templateId 聚合（转化×20 + 线索×5 + 曝光/100）
 * - 无 templateId 的指标行跳过；空数据返回空表
 * - replicaCounts / clickCounts 原有口径不回归
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"

const { GET } = await import("../route")

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    generationJob: { groupBy: vi.fn() },
    studioTemplateStat: { findMany: vi.fn(), upsert: vi.fn() },
    performanceMetric: { findMany: vi.fn() },
  },
}))

const jobGroupMock = vi.mocked(prisma.generationJob.groupBy, true)
const statMock = vi.mocked(prisma.studioTemplateStat, true)
const metricMock = vi.mocked(prisma.performanceMetric, true)

beforeEach(() => {
  jobGroupMock.mockReset().mockResolvedValue([])
  statMock.findMany.mockReset().mockResolvedValue([])
  metricMock.findMany.mockReset().mockResolvedValue([])
  statMock.upsert.mockReset()
})

describe("gallery-stats GET（营销指引回流聚合）", () => {
  it("performanceScores 按归因 templateId 聚合：转化×20 + 线索×5 + 曝光/100", async () => {
    metricMock.findMany.mockResolvedValueOnce([
      { attribution: { templateId: "tpl-a" }, impressions: 1000, views: 900, conversions: 3, leads: 2 },
      { attribution: { templateId: "tpl-a" }, impressions: 500, views: 400, conversions: 1, leads: 0 },
      { attribution: { templateId: null }, impressions: 999, views: 999, conversions: 9, leads: 9 },
    ] as never)

    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as {
      data: { performanceScores: Record<string, { views: number; conversions: number; score: number }> }
    }

    expect(json.data.performanceScores["tpl-a"]).toEqual({
      views: 1300,
      conversions: 4,
      score: 4 * 20 + 2 * 5 + Math.round(1300 / 100),
    })
    expect(json.data.performanceScores).not.toHaveProperty("null")
  })

  it("replicaCounts / clickCounts 原有口径不回归；空数据返回空表", async () => {
    jobGroupMock.mockResolvedValueOnce([
      { templateId: "tpl-b", _count: { _all: 7 } },
    ] as never)
    statMock.findMany.mockResolvedValueOnce([{ templateId: "tpl-b", clickCount: 3 }] as never)

    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as {
      data: {
        replicaCounts: Record<string, number>;
        clickCounts: Record<string, number>;
        performanceScores: Record<string, unknown>;
      }
    }

    expect(json.data.replicaCounts).toEqual({ "tpl-b": 7 })
    expect(json.data.clickCounts).toEqual({ "tpl-b": 3 })
    expect(json.data.performanceScores).toEqual({})
  })
})
