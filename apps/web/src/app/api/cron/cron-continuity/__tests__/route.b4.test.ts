/**
 * M11 B4 回归测试:/api/cron/cron-continuity 生产调用点
 *
 * 验证:
 * 1. 鉴权:无 Bearer / 错误 Bearer 返回 401(真实 cron-auth + CRON_SECRET env)
 * 2. 空排程 → 200 + 空汇总 + completed(low) 审计,traceId 前缀 cron-cron-continuity-
 * 3. 四向对账:
 *    - 捕获:enabled 排程无开放态快照 → captureSnapshot(state=scheduled,
 *      taskId=targetWorkflowTemplateId ?? schedule.id,contextPayload 仅 source 标识)
 *    - 恢复:paused 快照且排程启用 → transitionState scheduled
 *    - 刷新:cronExpression/nextRunAt 变化 → 快照元数据 update
 *    - 暂停:排程停用但快照仍开放(非 paused)→ transitionState paused
 * 4. 单 workspace 失败隔离 → partial(medium) 审计,仍返回 200
 * 5. 整体失败 → 200 + CRON_CRON_CONTINUITY_FAILED + failed(high) 审计(防重试风暴)
 * 6. traceId 贯穿 AuditLog contextSnapshot;workspaceResults 聚合 ≤ 50 条
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ============================================================
// Mock 依赖
// ============================================================

const mockListOpenSnapshots = vi.fn()
const mockCaptureSnapshot = vi.fn()
const mockTransitionState = vi.fn()
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)

vi.mock("@/lib/prisma", () => ({
  prisma: {
    userSchedule: {
      findMany: vi.fn(),
    },
    cronContinuitySnapshot: {
      update: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/memory/cron-continuity-service", () => ({
  CronContinuityService: {
    listOpenSnapshots: (...args: unknown[]) => mockListOpenSnapshots(...args),
    captureSnapshot: (...args: unknown[]) => mockCaptureSnapshot(...args),
    transitionState: (...args: unknown[]) => mockTransitionState(...args),
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// ============================================================
// 导入被测对象(在 mock 之后)
// ============================================================
import { GET } from "../route"
import { prisma } from "@/lib/prisma"

// ============================================================
// 测试数据
// ============================================================

interface ScheduleRow {
  id: string
  workspaceId: string
  enabled: boolean
  cronExpression: string | null
  nextRunAt: Date | null
  targetWorkflowTemplateId: string | null
}

function schedule(
  over: Partial<ScheduleRow> & { id: string; workspaceId: string },
): ScheduleRow {
  return {
    enabled: true,
    cronExpression: "0 9 * * *",
    nextRunAt: new Date("2026-09-04T02:00:00.000Z"),
    targetWorkflowTemplateId: "tpl-1",
    ...over,
  }
}

function openSnapshot(
  over: Partial<{
    snapshotId: string
    scheduleId: string
    state: string
    cronExpression: string | null
    nextRunAt: Date | null
  }> & { snapshotId: string; scheduleId: string },
) {
  return {
    state: "scheduled",
    cronExpression: "0 9 * * *",
    nextRunAt: new Date("2026-09-04T02:00:00.000Z"),
    ...over,
  }
}

function captured(snapshotId = "ccs-new-1") {
  return {
    snapshotId,
    state: "scheduled",
    contractSnapshot: { snapshotId, state: "scheduled" },
    precheck: { redactedCount: 0, redactedPaths: [] },
  }
}

const req = () =>
  new Request("http://localhost/api/cron/cron-continuity", {
    method: "GET",
    headers: { Authorization: "Bearer test-cron-secret" },
  })

// ============================================================
// 测试用例
// ============================================================

describe("M11 B4: /api/cron/cron-continuity 生产调用点回归测试", () => {
  const originalEnv = process.env.CRON_SECRET

  beforeEach(() => {
    vi.clearAllMocks()
    mockListOpenSnapshots.mockResolvedValue([])
    mockCaptureSnapshot.mockResolvedValue(captured())
    mockTransitionState.mockResolvedValue({
      snapshotId: "ccs-1",
      fromState: "scheduled",
      toState: "scheduled",
    })
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([])
    ;(prisma.cronContinuitySnapshot.update as ReturnType<typeof vi.fn>).mockResolvedValue({})
    mockWriteAuditLog.mockResolvedValue(undefined)
    process.env.CRON_SECRET = "test-cron-secret"
  })

  afterEach(() => {
    process.env.CRON_SECRET = originalEnv
  })

  it("无 Authorization 头应返回 401", async () => {
    const res = await GET(new Request("http://localhost/api/cron/cron-continuity"))

    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("UNAUTHORIZED")
    expect(mockCaptureSnapshot).not.toHaveBeenCalled()
    expect(mockListOpenSnapshots).not.toHaveBeenCalled()
  })

  it("错误 Bearer 应返回 401", async () => {
    const res = await GET(
      new Request("http://localhost/api/cron/cron-continuity", {
        headers: { Authorization: "Bearer wrong-secret" },
      }),
    )
    expect(res.status).toBe(401)
  })

  it("无排程 → 200 + 空汇总 + completed(low) 审计", async () => {
    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.traceId).toMatch(/^cron-cron-continuity-\d+-/)
    expect(body.data.workspacesScanned).toBe(0)
    expect(body.data.schedulesScanned).toBe(0)
    expect(body.data.snapshotsCaptured).toBe(0)
    expect(body.data.errors).toHaveLength(0)
    expect(mockCaptureSnapshot).not.toHaveBeenCalled()

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.cron-continuity.completed",
        riskLevel: "low",
      }),
    )
  })

  it("捕获:enabled 排程无快照 → captureSnapshot(scheduled),taskId 回退 schedule.id", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1" }),
      schedule({
        id: "sched-2",
        workspaceId: "ws-1",
        cronExpression: "30 10 * * *",
        nextRunAt: null,
        targetWorkflowTemplateId: null,
      }),
    ])

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.data.workspacesScanned).toBe(1)
    expect(body.data.schedulesScanned).toBe(2)
    expect(body.data.snapshotsCaptured).toBe(2)
    expect(body.data.workspaceResults[0]).toEqual(
      expect.objectContaining({
        workspaceId: "ws-1",
        status: "ok",
        captured: 2,
        refreshed: 0,
        paused: 0,
        resumed: 0,
      }),
    )

    expect(mockCaptureSnapshot).toHaveBeenCalledTimes(2)
    const [input1, ctx] = mockCaptureSnapshot.mock.calls[0]
    expect(input1).toEqual({
      workspaceId: "ws-1",
      scheduleId: "sched-1",
      taskId: "tpl-1",
      state: "scheduled",
      cronExpression: "0 9 * * *",
      nextRunAt: new Date("2026-09-04T02:00:00.000Z"),
      contextPayload: { source: "cron-cron-continuity" },
    })
    expect(mockCaptureSnapshot.mock.calls[1][0]).toEqual(
      expect.objectContaining({ scheduleId: "sched-2", taskId: "sched-2", nextRunAt: undefined }),
    )
    // actor/traceId 上下文注入
    expect(ctx).toEqual({
      actor: "system:cron-cron-continuity",
      traceId: body.data.traceId,
    })
  })

  it("恢复:paused 快照且排程启用 → transitionState scheduled,元数据一致不刷新", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1" }),
    ])
    mockListOpenSnapshots.mockResolvedValue([
      openSnapshot({ snapshotId: "ccs-1", scheduleId: "sched-1", state: "paused" }),
    ])
    mockTransitionState.mockResolvedValue({
      snapshotId: "ccs-1",
      fromState: "paused",
      toState: "scheduled",
    })

    const res = await GET(req())
    const body = await res.json()

    expect(body.data.snapshotsResumed).toBe(1)
    expect(mockTransitionState).toHaveBeenCalledTimes(1)
    expect(mockTransitionState.mock.calls[0][0]).toBe("ccs-1")
    expect(mockTransitionState.mock.calls[0][1]).toBe("scheduled")
    // 元数据一致 → 不刷新、不重复捕获
    expect(prisma.cronContinuitySnapshot.update).not.toHaveBeenCalled()
    expect(mockCaptureSnapshot).not.toHaveBeenCalled()
  })

  it("刷新:开放态快照 cronExpression/nextRunAt 变化 → 快照元数据 update", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1" }),
    ])
    mockListOpenSnapshots.mockResolvedValue([
      openSnapshot({
        snapshotId: "ccs-1",
        scheduleId: "sched-1",
        state: "scheduled",
        cronExpression: "0 8 * * *",
        nextRunAt: new Date("2026-09-04T01:00:00.000Z"),
      }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.data.snapshotsRefreshed).toBe(1)
    expect(body.data.snapshotsResumed).toBe(0)
    expect(prisma.cronContinuitySnapshot.update).toHaveBeenCalledWith({
      where: { snapshotId: "ccs-1" },
      data: {
        cronExpression: "0 9 * * *",
        nextRunAt: new Date("2026-09-04T02:00:00.000Z"),
      },
    })
    expect(mockCaptureSnapshot).not.toHaveBeenCalled()
  })

  it("暂停:排程停用但快照开放 → 孤儿快照置 paused,已 paused 不重复流转", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1", enabled: false }),
    ])
    mockListOpenSnapshots.mockResolvedValue([
      openSnapshot({ snapshotId: "ccs-1", scheduleId: "sched-1", state: "scheduled" }),
      openSnapshot({ snapshotId: "ccs-2", scheduleId: "sched-1", state: "paused" }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(body.data.snapshotsPaused).toBe(1)
    expect(mockTransitionState).toHaveBeenCalledTimes(1)
    expect(mockTransitionState.mock.calls[0][0]).toBe("ccs-1")
    expect(mockTransitionState.mock.calls[0][1]).toBe("paused")
    // 已 paused 的孤儿快照不重复流转
    expect(mockTransitionState.mock.calls.every((c) => c[0] !== "ccs-2")).toBe(true)
    expect(mockCaptureSnapshot).not.toHaveBeenCalled()
    expect(body.data.workspaceResults[0]).toEqual(
      expect.objectContaining({ workspaceId: "ws-1", status: "ok", paused: 1 }),
    )
  })

  it("失败隔离:单 workspace 抛错 → partial(medium) 审计,其余 workspace 继续", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1" }),
      schedule({ id: "sched-2", workspaceId: "ws-2" }),
    ])
    mockListOpenSnapshots.mockImplementation((ws: string) =>
      ws === "ws-1" ? Promise.reject(new Error("db down")) : Promise.resolve([]),
    )

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.data.errors).toEqual([{ workspaceId: "ws-1", error: "db down" }])
    // ws-2 不受 ws-1 失败影响,正常完成捕获
    expect(body.data.workspaceResults).toHaveLength(1)
    expect(body.data.workspaceResults[0]).toEqual(
      expect.objectContaining({ workspaceId: "ws-2", status: "ok", captured: 1 }),
    )
    expect(mockCaptureSnapshot).toHaveBeenCalledTimes(1)
    expect(mockCaptureSnapshot.mock.calls[0][0]).toEqual(
      expect.objectContaining({ workspaceId: "ws-2" }),
    )

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.cron-continuity.partial",
        riskLevel: "medium",
      }),
    )
  })

  it("整体失败:排程查询抛错 → 200 + CRON_CRON_CONTINUITY_FAILED + failed(high) 审计", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("db connection lost"),
    )

    const res = await GET(req())
    // cron 失败仍返回 200,避免调度平台反复重试(参 memory-distill 模式)
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("CRON_CRON_CONTINUITY_FAILED")
    expect(body.error.message).toBe("db connection lost")
    expect(body.error.traceId).toMatch(/^cron-cron-continuity-\d+-/)

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.cron-continuity.failed",
        riskLevel: "high",
        contextSnapshot: expect.objectContaining({ error: "db connection lost" }),
      }),
    )
  })

  it("traceId 贯穿 AuditLog:targetId/contextSnapshot 与响应一致", async () => {
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      schedule({ id: "sched-1", workspaceId: "ws-1" }),
    ])

    const res = await GET(req())
    const body = await res.json()

    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1)
    const auditInput = mockWriteAuditLog.mock.calls[0][0]
    expect(auditInput.targetId).toBe(body.data.traceId)
    expect(auditInput.contextSnapshot.traceId).toBe(body.data.traceId)
    expect(auditInput.actor).toBe("system:cron-cron-continuity")
    expect(auditInput.contextSnapshot.errors).toHaveLength(0)
  })

  it("workspaceResults 聚合截断 ≤ 50 条,summary 计数不受影响", async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      schedule({ id: `sched-${i + 1}`, workspaceId: `ws-${i + 1}` }),
    )
    ;(prisma.userSchedule.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(rows)

    const res = await GET(req())
    const body = await res.json()

    expect(body.data.workspacesScanned).toBe(60)
    expect(body.data.snapshotsCaptured).toBe(60) // 计数在对账阶段全量累加
    expect(body.data.workspaceResults).toHaveLength(50) // 响应聚合截断
    expect(
      body.data.workspaceResults.every((r: { status: string }) => r.status === "ok"),
    ).toBe(true)
  })
})