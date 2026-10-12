// @vitest-environment node
/**
 * 项目管理聚合单测（闭环批次 B：双域收敛）
 *
 * 覆盖：
 * - studio 战役（content-factory 域脚本 status 非 null）→ 项目行（label/成本/发布状态）
 * - legacy workflow 行（workflowRunId 非空）行为不回归
 * - 双域合并时间倒序 + KPI 合并
 * - getStudioProjectDetail：脚本分镜/发布回执/成本
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"
import { getStudioProjectDetail, listFactoryProjects } from "../projects-service"

vi.mock("@/lib/server/growth/asset-cdn", () => ({
  resolveAssetUrl: vi.fn((_assetId: string | null, _kind: string) => null),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    videoScript: { findMany: vi.fn(), findFirst: vi.fn() },
    masterVideo: { findMany: vi.fn() },
    shotCandidate: { findMany: vi.fn() },
    shotSelection: { findMany: vi.fn() },
    actionReceipt: { findMany: vi.fn() },
    performanceSnapshot: { findMany: vi.fn() },
    generationJob: { groupBy: vi.fn(), findMany: vi.fn() },
    publishTask: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    asset: { findMany: vi.fn() },
  },
}))

const prismaMock = vi.mocked(prisma, true)

/** videoScript 双域分支桩：legacy 域 workflowRunId 非空查询；studio 域 status 非 null 查询 */
function stubScriptFinder(legacyRows: unknown[], studioRows: unknown[]) {
  prismaMock.videoScript.findMany.mockImplementation(async (args?: unknown) => {
    const where = (args as { where?: Record<string, unknown> } | undefined)?.where
    if (where && "status" in where) return studioRows
    return legacyRows
  })
}

beforeEach(() => {
  prismaMock.videoScript.findMany.mockReset()
  prismaMock.videoScript.findFirst.mockReset()
  prismaMock.masterVideo.findMany.mockReset().mockResolvedValue([])
  prismaMock.shotCandidate.findMany.mockReset().mockResolvedValue([])
  prismaMock.shotSelection.findMany.mockReset().mockResolvedValue([])
  prismaMock.actionReceipt.findMany.mockReset().mockResolvedValue([])
  prismaMock.performanceSnapshot.findMany.mockReset().mockResolvedValue([])
  prismaMock.generationJob.groupBy.mockReset().mockResolvedValue([])
  prismaMock.generationJob.findMany.mockReset().mockResolvedValue([])
  prismaMock.publishTask.findMany.mockReset().mockResolvedValue([])
  prismaMock.campaign.findMany.mockReset().mockResolvedValue([])
  prismaMock.asset.findMany.mockReset().mockResolvedValue([])
})

describe("listFactoryProjects 双域收敛（闭环批次 B）", () => {
  it("studio 战役 → 项目行（label/发布平台/成本/状态），legacy 行不回归", async () => {
    stubScriptFinder(
      [
        {
          id: "script-legacy",
          workflowRunId: "run-legacy",
          cta: "Legacy CTA",
          storyboard: [{ shotId: "s1" }],
          createdAt: new Date("2026-09-27T08:00:00Z"),
        },
      ],
      [
        {
          id: "script-studio",
          workflowRunId: "",
          cta: "点击询盘",
          storyboard: [{ shotId: "s1" }, { shotId: "s2" }, { shotId: "s3" }],
          createdAt: new Date("2026-09-28T10:00:00Z"),
          campaignId: "camp-1",
          status: "approved",
        },
      ],
    )
    prismaMock.generationJob.groupBy.mockResolvedValueOnce([
      { scriptId: "script-studio", status: "SUCCEEDED", _count: { _all: 3 }, _sum: { actualCost: 2 } },
    ] as never)
    prismaMock.publishTask.findMany.mockResolvedValueOnce([
      { id: "pt-1", campaignId: "camp-1", channel: "mock", status: "PUBLISHED", failureReason: null },
    ] as never)
    prismaMock.campaign.findMany.mockResolvedValueOnce([{ id: "camp-1", name: "十月新品视频" }] as never)

    const overview = await listFactoryProjects("ws-1")

    expect(overview.total).toBe(2)
    const studio = overview.projects.find((p) => p.source === "studio")
    expect(studio).toMatchObject({
      workflowRunId: "script-studio",
      label: "十月新品视频",
      cta: "点击询盘",
      shots: 3,
      candidates: 3,
      selectedShots: 3,
      cost: 2,
      runStatus: "completed",
      publishedPlatforms: ["mock"],
    })
    expect(overview.publishedCount).toBe(1)
    const legacy = overview.projects.find((p) => p.workflowRunId === "run-legacy")
    expect(legacy?.source).toBeUndefined()
    expect(legacy?.cta).toBe("Legacy CTA")
  })

  it("发布失败 → studio 行 failed（含失败原因）", async () => {
    stubScriptFinder([], [
      {
        id: "script-fail",
        workflowRunId: "",
        cta: "CTA",
        storyboard: [],
        createdAt: new Date("2026-09-28T10:00:00Z"),
        campaignId: "camp-2",
        status: "approved",
      },
    ])
    prismaMock.publishTask.findMany.mockResolvedValueOnce([
      {
        id: "pt-2",
        campaignId: "camp-2",
        channel: "mock",
        status: "FAILED",
        failureReason: { message: "上游 502" },
      },
    ] as never)

    const overview = await listFactoryProjects("ws-1")

    const row = overview.projects.find((p) => p.scriptId === "script-fail")
    expect(row?.runStatus).toBe("failed")
    expect(row?.errorMessage).toBe("上游 502")
  })
})

describe("getStudioProjectDetail（studio 战役详情）", () => {
  it("脚本分镜 + 发布回执 + 成本；legacy 域脚本返回 null", async () => {
    prismaMock.videoScript.findFirst.mockResolvedValueOnce({
      id: "script-studio",
      cta: "点击询盘",
      storyboard: [
        { shotId: "s1", durationSec: 5, visualDescription: "产品特写", dialogue: "大家好" },
      ],
      createdAt: new Date("2026-09-28T10:00:00Z"),
      campaignId: "camp-1",
      status: "approved",
    } as never)
    prismaMock.generationJob.findMany.mockResolvedValueOnce([
      {
        id: "job-1",
        jobType: "image",
        status: "SUCCEEDED",
        model: "gpt-image-2-5-flare",
        actualCost: 0.11,
        outputAssetIds: ["asset-1"],
        inputSnapshot: { prompt: "复刻主图" },
        createdAt: new Date("2026-09-28T10:01:00Z"),
      },
    ] as never)
    prismaMock.publishTask.findMany.mockResolvedValueOnce([
      { id: "pt-1", channel: "mock", status: "PUBLISHED", updatedAt: new Date("2026-09-28T11:00:00Z"), failureReason: null },
    ] as never)
    prismaMock.asset.findMany.mockResolvedValueOnce([{ id: "asset-1", fileType: "image/png" }] as never)

    const detail = await getStudioProjectDetail("ws-1", "script-studio")

    expect(detail).not.toBeNull()
    expect(detail?.run).toMatchObject({ runId: "script-studio", status: "completed" })
    expect(detail?.script?.shots[0]).toMatchObject({
      shotId: "s1",
      visualPrompt: "产品特写",
      voiceover: "大家好",
    })
    expect(detail?.cost).toBe(0.11)
    expect(detail?.receipts[0]).toMatchObject({
      connectorId: "social.publish.mock",
      outcome: "success",
    })

    // legacy 域脚本（status null）→ null（由 getProjectDetail 承接）
    prismaMock.videoScript.findFirst.mockResolvedValueOnce(null)
    expect(await getStudioProjectDetail("ws-1", "script-legacy")).toBeNull()
  })
})
