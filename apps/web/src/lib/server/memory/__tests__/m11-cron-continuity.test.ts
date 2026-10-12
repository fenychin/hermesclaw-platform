/**
 * M11 B4 回归测试:CronContinuityService 快照→交接→接管全链路
 *
 * 验证:
 * 1. 全链路 e2e:capture(scheduled) → transitionState(running) → recordHandoff
 *    (快照置 handed-off 终态 + CronHandoffRecord 落库) → takeOver(新快照续链,
 *    lastReceiptId 强制指向前驱,前驱保持终态)
 * 2. 状态机:同态流转幂等 / 非法流转拒绝 / 终态不可交接 / takeOver 前驱前置校验
 * 3. 隐私 §4 规则2:内容级承载 key(memoryContent/userExplicitContent[s])命中即抛
 *    CronContinuityPrivacyError,fail-closed 零落库;证据引用形态放行
 * 4. 隐私 §4 规则5:凭据形态字符串叶整叶 [REDACTED] 消毒 + 路径留痕
 *    (载荷 + continuityNotes 双面;复用 SkillForgeService.isRestrictedContent 单源)
 * 5. 契约 parse 防线:checkpointId acp- 前缀 / cronExpression 上限 / handoff reason 枚举
 * 6. 查询面(对账数据源):listOpenSnapshots 开放态过滤 / getLatestSnapshot 链头
 *
 * 测试策略:内存双表模拟 prisma(Snapshot/Handoff),交接链真实串连;
 * SkillForgeService.isRestrictedContent mock(单源隔离);契约真实 zod 参与。
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { ZodError } from "zod"

// ============================================================
// Mock 依赖
// ============================================================

const mockIsRestrictedContent = vi.fn()

// 内存双表(vi.hoisted 供 mock factory 与用例共享)
const tables = vi.hoisted(() => ({
  snapshots: [] as Array<{
    snapshotId: string
    workspaceId: string
    scheduleId: string
    taskId: string
    state: string
    cronExpression: string | null
    nextRunAt: Date | null
    checkpointId: string | null
    contextPayload: Record<string, unknown>
    lastReceiptId: string | null
    continuityNotes: string | null
    capturedAt: Date
  }>,
  handoffs: [] as Array<{
    snapshotId: string
    fromInstanceId: string
    toInstanceId: string
    handoffAt: Date
    reason: string
  }>,
}))

vi.mock("@/generated/prisma-v3/client", () => ({ Prisma: {} }))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    cronContinuitySnapshot: {
      create: vi.fn(async ({ data }: { data: (typeof tables.snapshots)[number] }) => {
        const row = { ...data }
        tables.snapshots.push(row)
        return row
      }),
      update: vi.fn(async ({
        where,
        data,
      }: {
        where: { snapshotId: string }
        data: Partial<(typeof tables.snapshots)[number]>
      }) => {
        const row = tables.snapshots.find((r) => r.snapshotId === where.snapshotId)
        if (!row) throw new Error(`快照不存在：${where.snapshotId}`)
        Object.assign(row, data)
        return row
      }),
      findUnique: vi.fn(async ({ where }: { where: { snapshotId: string } }) =>
        tables.snapshots.find((r) => r.snapshotId === where.snapshotId) ?? null,
      ),
      findMany: vi.fn(async ({
        where,
      }: {
        where?: { workspaceId?: string; state?: { in?: string[] } }
      }) =>
        tables.snapshots.filter(
          (r) =>
            (!where?.workspaceId || r.workspaceId === where.workspaceId) &&
            (!where?.state?.in || where.state.in.includes(r.state)),
        ),
      ),
      findFirst: vi.fn(async ({
        where,
      }: {
        where?: { workspaceId?: string; scheduleId?: string }
      }) => {
        const rows = tables.snapshots
          .filter(
            (r) =>
              (!where?.workspaceId || r.workspaceId === where.workspaceId) &&
              (!where?.scheduleId || r.scheduleId === where.scheduleId),
          )
          .sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime())
        return rows[0] ?? null
      }),
    },
    cronHandoffRecord: {
      create: vi.fn(async ({ data }: { data: (typeof tables.handoffs)[number] }) => {
        const row = { ...data }
        tables.handoffs.push(row)
        return row
      }),
    },
    $transaction: vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
  },
}))

vi.mock("../skill-forge-service", () => ({
  SkillForgeService: {
    isRestrictedContent: (...args: unknown[]) => mockIsRestrictedContent(...args),
  },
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
import {
  CronContinuityService,
  CronContinuityPrivacyError,
  OPEN_SNAPSHOT_STATES,
  type RecordHandoffInput,
} from "../cron-continuity-service"
import { prisma } from "@/lib/prisma"

// ============================================================
// 测试数据
// ============================================================

const CTX = { actor: "system:test", traceId: "tr-b4" }

const BASE_INPUT = {
  workspaceId: "ws-1",
  scheduleId: "sched-1",
  taskId: "task-1",
}

function snapshotRow(
  snapshotId: string,
  state: string,
  over?: Partial<(typeof tables.snapshots)[number]>,
): (typeof tables.snapshots)[number] {
  return {
    snapshotId,
    workspaceId: "ws-1",
    scheduleId: "sched-1",
    taskId: "task-1",
    state,
    cronExpression: null,
    nextRunAt: null,
    checkpointId: null,
    contextPayload: {},
    lastReceiptId: null,
    continuityNotes: null,
    capturedAt: new Date("2026-09-03T00:00:00.000Z"),
    ...over,
  }
}

const updateFn = () => prisma.cronContinuitySnapshot.update as ReturnType<typeof vi.fn>

// ============================================================
// 测试用例
// ============================================================

describe("M11 B4: CronContinuityService 快照→交接→接管全链路", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.snapshots.length = 0
    tables.handoffs.length = 0
    mockIsRestrictedContent.mockReturnValue(false)
  })

  it("全链路:捕获(scheduled)→流转(running)→交接(handed-off+HandoffRecord)→接管(新快照续链)", async () => {
    const first = await CronContinuityService.captureSnapshot(
      {
        ...BASE_INPUT,
        cronExpression: "0 9 * * *",
        nextRunAt: new Date("2026-09-04T02:00:00.000Z"),
        contextPayload: { source: "cron-cron-continuity" },
      },
      CTX,
    )
    expect(first.snapshotId).toMatch(/^ccs-/)
    expect(first.state).toBe("scheduled")
    expect(first.precheck.redactedCount).toBe(0)
    expect(tables.snapshots).toHaveLength(1)
    expect(tables.snapshots[0].cronExpression).toBe("0 9 * * *")

    const running = await CronContinuityService.transitionState(first.snapshotId, "running", CTX)
    expect(running).toEqual({
      snapshotId: first.snapshotId,
      fromState: "scheduled",
      toState: "running",
    })
    expect(tables.snapshots[0].state).toBe("running")

    const handoff = await CronContinuityService.recordHandoff(
      {
        snapshotId: first.snapshotId,
        fromInstanceId: "inst-a",
        toInstanceId: "inst-b",
        reason: "restart",
      },
      CTX,
    )
    expect(handoff.snapshotState).toBe("handed-off")
    expect(tables.handoffs).toHaveLength(1)
    expect(tables.handoffs[0]).toEqual(
      expect.objectContaining({
        snapshotId: first.snapshotId,
        fromInstanceId: "inst-a",
        toInstanceId: "inst-b",
        reason: "restart",
      }),
    )
    expect(tables.snapshots[0].state).toBe("handed-off")

    const second = await CronContinuityService.takeOver(
      { ...BASE_INPUT, fromSnapshotId: first.snapshotId },
      CTX,
    )
    expect(second.snapshotId).not.toBe(first.snapshotId)
    expect(tables.snapshots).toHaveLength(2)
    // 交接链:lastReceiptId 强制指向前驱,不可自定义
    expect(second.contractSnapshot.lastReceiptId).toBe(first.snapshotId)
    expect(tables.snapshots[1].lastReceiptId).toBe(first.snapshotId)
    // 缺省 continuityNotes 自动留痕接管来源
    expect(tables.snapshots[1].continuityNotes).toBe(`接管自 ${first.snapshotId}`)
    expect(tables.snapshots[1].state).toBe("scheduled")
    // 前驱保持 handed-off 终态(历史快照不复活)
    expect(tables.snapshots[0].state).toBe("handed-off")
  })

  it("同态流转幂等:state 已是目标态 → 无操作,不触发 update", async () => {
    const snap = await CronContinuityService.captureSnapshot(BASE_INPUT, CTX)
    const outcome = await CronContinuityService.transitionState(snap.snapshotId, "scheduled", CTX)
    expect(outcome).toEqual({
      snapshotId: snap.snapshotId,
      fromState: "scheduled",
      toState: "scheduled",
    })
    expect(updateFn()).not.toHaveBeenCalled()
  })

  it("非法流转:scheduled→completed 与 completed→running 均拒绝,库内状态不变", async () => {
    const snap = await CronContinuityService.captureSnapshot(BASE_INPUT, CTX)
    await expect(
      CronContinuityService.transitionState(snap.snapshotId, "completed", CTX),
    ).rejects.toThrow("非法状态流转")

    tables.snapshots.push(snapshotRow("ccs-done", "completed"))
    await expect(
      CronContinuityService.transitionState("ccs-done", "running", CTX),
    ).rejects.toThrow("非法状态流转")
    expect(tables.snapshots[0].state).toBe("scheduled")
    expect(tables.snapshots[1].state).toBe("completed")
  })

  it("终态不可交接:completed 快照 recordHandoff → 拒绝,HandoffRecord 零落库", async () => {
    tables.snapshots.push(snapshotRow("ccs-done", "completed"))
    await expect(
      CronContinuityService.recordHandoff(
        { snapshotId: "ccs-done", fromInstanceId: "inst-a", toInstanceId: "inst-b", reason: "manual" },
        CTX,
      ),
    ).rejects.toThrow("快照不可交接")
    expect(tables.handoffs).toHaveLength(0)
    expect(tables.snapshots[0].state).toBe("completed")
  })

  it("takeOver 前置校验:前驱未交接(scheduled)→ 拒绝", async () => {
    tables.snapshots.push(snapshotRow("ccs-live", "scheduled"))
    await expect(
      CronContinuityService.takeOver({ ...BASE_INPUT, fromSnapshotId: "ccs-live" }, CTX),
    ).rejects.toThrow("前驱快照未交接")
    expect(tables.snapshots).toHaveLength(1)
  })

  it("takeOver 前置校验:前驱不存在 → 拒绝", async () => {
    await expect(
      CronContinuityService.takeOver({ ...BASE_INPUT, fromSnapshotId: "ccs-ghost" }, CTX),
    ).rejects.toThrow("前驱快照不存在")
    expect(tables.snapshots).toHaveLength(0)
  })

  it("快照不存在:transitionState / recordHandoff 对未知 snapshotId 拒绝", async () => {
    await expect(
      CronContinuityService.transitionState("ccs-ghost", "running", CTX),
    ).rejects.toThrow("快照不存在")
    await expect(
      CronContinuityService.recordHandoff(
        { snapshotId: "ccs-ghost", fromInstanceId: "a", toInstanceId: "b", reason: "timeout" },
        CTX,
      ),
    ).rejects.toThrow("被交接快照不存在")
  })
})

describe("M11 B4: 隐私 precheck 规则2(内容级承载拒绝,fail-closed)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.snapshots.length = 0
    tables.handoffs.length = 0
    mockIsRestrictedContent.mockReturnValue(false)
  })

  it("顶层 memoryContent key → 抛 CronContinuityPrivacyError,violations 留痕,零落库", async () => {
    let caught: unknown
    try {
      await CronContinuityService.captureSnapshot(
        { ...BASE_INPUT, contextPayload: { memoryContent: "用户记忆原文,禁止快照承载" } },
        CTX,
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(CronContinuityPrivacyError)
    expect((caught as CronContinuityPrivacyError).violations).toEqual(["$.memoryContent"])
    expect(tables.snapshots).toHaveLength(0)
  })

  it("深层嵌套 userExplicitContents 同样命中(路径完整留痕)", async () => {
    let caught: unknown
    try {
      await CronContinuityService.captureSnapshot(
        { ...BASE_INPUT, contextPayload: { meta: { nested: { userExplicitContents: ["a"] } } } },
        CTX,
      )
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(CronContinuityPrivacyError)
    expect((caught as CronContinuityPrivacyError).violations).toEqual([
      "$.meta.nested.userExplicitContents",
    ])
    expect(tables.snapshots).toHaveLength(0)
  })

  it("证据引用形态放行:{ sessionIds, occurrences } 可入快照", async () => {
    const result = await CronContinuityService.captureSnapshot(
      {
        ...BASE_INPUT,
        contextPayload: {
          source: "test",
          memoryEvidence: { sessionIds: ["s-1", "s-2"], occurrences: 2 },
        },
      },
      CTX,
    )
    expect(tables.snapshots[0].contextPayload).toEqual({
      source: "test",
      memoryEvidence: { sessionIds: ["s-1", "s-2"], occurrences: 2 },
    })
    expect(result.precheck.redactedCount).toBe(0)
  })
})

describe("M11 B4: 隐私 precheck 规则5(凭据形态 [REDACTED] 消毒)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.snapshots.length = 0
    tables.handoffs.length = 0
    mockIsRestrictedContent.mockImplementation((text: string) => text.startsWith("sk-"))
  })

  it("载荷字符串叶命中 → 整叶 [REDACTED],干净叶保留,路径按遍历序留痕", async () => {
    const result = await CronContinuityService.captureSnapshot(
      {
        ...BASE_INPUT,
        contextPayload: {
          token: "sk-abc123",
          note: "普通备注",
          nested: { secret: "sk-xyz", keep: 42 },
          tags: ["sk-arr", "ok"],
        },
      },
      CTX,
    )
    expect(tables.snapshots[0].contextPayload).toEqual({
      token: "[REDACTED]",
      note: "普通备注",
      nested: { secret: "[REDACTED]", keep: 42 },
      tags: ["[REDACTED]", "ok"],
    })
    expect(result.precheck.redactedCount).toBe(3)
    expect(result.precheck.redactedPaths).toEqual(["$.token", "$.nested.secret", "$.tags[0]"])
  })

  it("continuityNotes 凭据形态 → 消毒为 [REDACTED],路径 $.continuityNotes 留痕", async () => {
    const result = await CronContinuityService.captureSnapshot(
      { ...BASE_INPUT, continuityNotes: "sk-note-leak" },
      CTX,
    )
    expect(tables.snapshots[0].continuityNotes).toBe("[REDACTED]")
    expect(result.precheck.redactedPaths).toContain("$.continuityNotes")
    expect(result.precheck.redactedCount).toBe(1)
  })

  it("干净备注原样保留,零消毒留痕", async () => {
    const result = await CronContinuityService.captureSnapshot(
      { ...BASE_INPUT, continuityNotes: "普通交接备注" },
      CTX,
    )
    expect(tables.snapshots[0].continuityNotes).toBe("普通交接备注")
    expect(result.precheck.redactedCount).toBe(0)
    expect(result.precheck.redactedPaths).toEqual([])
  })
})

describe("M11 B4: 契约 parse 防线(真实 zod)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.snapshots.length = 0
    tables.handoffs.length = 0
    mockIsRestrictedContent.mockReturnValue(false)
  })

  it("checkpointId 缺 acp- 前缀 → ZodError,零落库", async () => {
    await expect(
      CronContinuityService.captureSnapshot({ ...BASE_INPUT, checkpointId: "chk-1" }, CTX),
    ).rejects.toThrow(ZodError)
    expect(tables.snapshots).toHaveLength(0)
  })

  it("cronExpression 超 100 字符 → ZodError", async () => {
    await expect(
      CronContinuityService.captureSnapshot({ ...BASE_INPUT, cronExpression: "0 ".repeat(51) }, CTX),
    ).rejects.toThrow(ZodError)
    expect(tables.snapshots).toHaveLength(0)
  })

  it("handoff reason 非契约枚举 → ZodError,HandoffRecord 零落库", async () => {
    const badInput = {
      snapshotId: "ccs-x",
      fromInstanceId: "inst-a",
      toInstanceId: "inst-b",
      reason: "boom",
    } as unknown as RecordHandoffInput
    await expect(CronContinuityService.recordHandoff(badInput, CTX)).rejects.toThrow(ZodError)
    expect(tables.handoffs).toHaveLength(0)
  })
})

describe("M11 B4: 查询面(对账数据源)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tables.snapshots.length = 0
    tables.handoffs.length = 0
    mockIsRestrictedContent.mockReturnValue(false)
  })

  it("listOpenSnapshots 仅返回开放态(排除 handed-off/completed 终态)", async () => {
    expect(OPEN_SNAPSHOT_STATES).toEqual(["scheduled", "running", "paused"])
    tables.snapshots.push(
      snapshotRow("ccs-1", "scheduled"),
      snapshotRow("ccs-2", "running"),
      snapshotRow("ccs-3", "paused"),
      snapshotRow("ccs-4", "completed"),
      snapshotRow("ccs-5", "handed-off"),
      snapshotRow("ccs-6", "scheduled", { scheduleId: "sched-2" }),
    )
    const open = await CronContinuityService.listOpenSnapshots("ws-1")
    expect(open.map((r) => r.snapshotId).sort()).toEqual(["ccs-1", "ccs-2", "ccs-3", "ccs-6"])
  })

  it("getLatestSnapshot 按 capturedAt desc 返回链头(交接链头查询)", async () => {
    tables.snapshots.push(
      snapshotRow("ccs-old", "handed-off", {
        scheduleId: "sched-9",
        capturedAt: new Date("2026-09-01T00:00:00.000Z"),
      }),
      snapshotRow("ccs-new", "scheduled", {
        scheduleId: "sched-9",
        capturedAt: new Date("2026-09-03T00:00:00.000Z"),
      }),
    )
    const latest = await CronContinuityService.getLatestSnapshot("ws-1", "sched-9")
    expect(latest?.snapshotId).toBe("ccs-new")
  })
})
