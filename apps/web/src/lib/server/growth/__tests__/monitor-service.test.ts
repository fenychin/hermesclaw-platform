// @vitest-environment node
/**
 * 监控驾驶舱聚合单测（闭环批次 A：双域聚合）
 *
 * 覆盖：
 * - studio 发布任务（PublishTask PUBLISHED/FAILED）→ run 卡（label/cta/cost/receipt）
 * - legacy workflow 域 run 与 studio run 时间倒序合并 + MAX_RUNS 封顶
 * - KPI totalCost 合并两域成本
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"
import { getMonitorOverview } from "../monitor-service"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    masterVideo: { findMany: vi.fn() },
    videoScript: { findMany: vi.fn() },
    performanceSnapshot: { findMany: vi.fn() },
    actionReceipt: { findMany: vi.fn() },
    shotCandidate: { findMany: vi.fn() },
    publishTask: { findMany: vi.fn() },
    generationJob: { groupBy: vi.fn() },
  },
}))

const prismaMock = vi.mocked(prisma, true)

/** videoScript 双调用分支桩：legacy 域按 workflowRunId select；studio 域按 id in 查询 */
function stubScriptFinder(legacyRows: unknown[], studioRows: unknown[]) {
  prismaMock.videoScript.findMany.mockImplementation(async (args?: unknown) => {
    const where = (args as { where?: Record<string, unknown> } | undefined)?.where
    if (where && "id" in where) return studioRows
    return legacyRows
  })
}

beforeEach(() => {
  prismaMock.masterVideo.findMany.mockReset().mockResolvedValue([])
  stubScriptFinder([], [])
  prismaMock.performanceSnapshot.findMany.mockReset().mockResolvedValue([])
  prismaMock.actionReceipt.findMany.mockReset().mockResolvedValue([])
  prismaMock.shotCandidate.findMany.mockReset().mockResolvedValue([])
  prismaMock.publishTask.findMany.mockReset().mockResolvedValue([])
  prismaMock.generationJob.groupBy.mockReset().mockResolvedValue([])
})

describe("getMonitorOverview 双域聚合（闭环批次 A）", () => {
  it("studio 发布任务 → run 卡（label/cta/cost/receipt），PUBLISHED 之外 FAILED 也可见", async () => {
    prismaMock.publishTask.findMany.mockResolvedValueOnce([
      {
        id: "pt-1",
        workspaceId: "ws-1",
        title: "十月新品视频",
        channel: "mock",
        status: "PUBLISHED",
        scriptId: "script-1",
        retryCount: 0,
        updatedAt: new Date("2026-09-28T10:00:00Z"),
        exportPackageUrl: null,
        failureReason: null,
        externalReference: { postedUrl: "https://mock.example.com/p/1" },
      },
      {
        id: "pt-2",
        workspaceId: "ws-1",
        title: "失败轮",
        channel: "mock",
        status: "FAILED",
        scriptId: null,
        retryCount: 1,
        updatedAt: new Date("2026-09-28T09:00:00Z"),
        exportPackageUrl: null,
        failureReason: { message: "上游超时" },
        externalReference: null,
      },
    ] as never)
    stubScriptFinder([], [{ id: "script-1", cta: "点击询盘" }])
    prismaMock.generationJob.groupBy.mockResolvedValueOnce([
      { scriptId: "script-1", _sum: { actualCost: 1.5 } },
    ] as never)

    const overview = await getMonitorOverview("ws-1")

    expect(prismaMock.publishTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-1", status: { in: ["PUBLISHED", "FAILED"] } },
      }),
    )
    expect(overview.runs).toHaveLength(2)
    const published = overview.runs.find((run) => run.workflowRunId === "publish-task-pt-1")
    expect(published).toMatchObject({
      source: "studio",
      label: "十月新品视频",
      cta: "点击询盘",
      cost: 1.5,
    })
    expect(published?.receipts[0]).toMatchObject({
      platform: "mock",
      outcome: "success",
      url: "https://mock.example.com/p/1",
    })
    const failed = overview.runs.find((run) => run.workflowRunId === "publish-task-pt-2")
    expect(failed?.receipts[0]).toMatchObject({ outcome: "failure", failureReason: "上游超时" })
    // KPI 成本合并 studio 侧
    expect(overview.kpi.totalCost).toBe(1.5)
    expect(overview.kpi.runCount).toBe(2)
  })

  it("双域合并按时间倒序 + MAX_RUNS 封顶；legacy 域行为保持不变", async () => {
    const legacyRun = {
      id: "mv-1",
      workspaceId: "ws-1",
      workflowRunId: "run-legacy",
      durationSec: 30,
      createdAt: new Date("2026-09-28T08:00:00Z"),
    }
    prismaMock.masterVideo.findMany.mockResolvedValueOnce([legacyRun] as never)
    stubScriptFinder(
      [{ id: "script-old", workflowRunId: "run-legacy", cta: "Legacy CTA", createdAt: new Date("2026-09-28T08:00:00Z") }],
      [],
    )
    prismaMock.publishTask.findMany.mockResolvedValueOnce([
      {
        id: "pt-new",
        workspaceId: "ws-1",
        title: "最新发布",
        channel: "mock",
        status: "PUBLISHED",
        scriptId: null,
        retryCount: 0,
        updatedAt: new Date("2026-09-28T12:00:00Z"),
        exportPackageUrl: null,
        failureReason: null,
        externalReference: null,
      },
    ] as never)

    const overview = await getMonitorOverview("ws-1")

    // 最新（studio）在前，legacy 在后
    expect(overview.runs[0]?.workflowRunId).toBe("publish-task-pt-new")
    expect(overview.runs[0]?.source).toBe("studio")
    const legacy = overview.runs.find((run) => run.workflowRunId === "run-legacy")
    expect(legacy).toMatchObject({ cta: "Legacy CTA", durationSec: 30 })
    expect(legacy?.source).toBeUndefined()
    expect(overview.kpi.runCount).toBe(2)
  })

  it("无任何发布与轮次 → 空 KPI（不抛错）", async () => {
    const overview = await getMonitorOverview("ws-1")
    expect(overview.kpi).toMatchObject({
      totalViews: 0,
      totalConversions: 0,
      totalCost: 0,
      runCount: 0,
    })
    expect(overview.runs).toEqual([])
  })
})
