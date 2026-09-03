/**
 * M11 B3 回归测试:MemoryDistillService 启发式提炼流水线
 *
 * 验证:
 * 1. 契约先校验 + tier 承载:tierScope 仅 session → 零 finding,零扫描,degradedTo 留痕
 * 2. 隐私 §4 规则5:restricted 记忆(tags 约定标记 / 内容凭据形态)排除出分析池并留痕
 * 3. 启发式 A pattern:同主题 ≥3 证据聚合,confidence 随证据量收敛 ≤ 0.9
 * 4. 隐私 §4 规则2:user-explicit 记忆可作证据引用,但不参与晋升、不参与 skill 候选
 * 5. 启发式 B skill-candidate:失败信号 ≥2 → 携带 SkillForgeInput(proposedBy=system)
 * 6. Forge 联动:submitted 计入 outcomes;rejected-precheck 留痕;抛错 → status=partial 隔离
 * 7. 启发式 C insight:short ≥5
 * 8. short→mid 晋升:$transaction(update type=mid + version increment + MemoryRevision
 *    reason="m11-distill-promote: short→mid");PROMOTE_LIMIT=20 上限留痕
 *
 * 测试策略:Mock prisma / SkillForgeService(隔离锻造面)/ logger;契约真实 zod 参与。
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock 依赖
// ============================================================

const mockIsRestrictedContent = vi.fn()
const mockProcessForgeInput = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    memory: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
    memoryRevision: {
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))

vi.mock("../skill-forge-service", () => ({
  SkillForgeService: {
    isRestrictedContent: (...args: unknown[]) => mockIsRestrictedContent(...args),
    processForgeInput: (...args: unknown[]) => mockProcessForgeInput(...args),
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
import { MemoryDistillService } from "../memory-distill-service"
import { prisma } from "@/lib/prisma"
import type { MemoryDistillJob } from "@orrix/agent-os/event-contracts"

// ============================================================
// 测试数据工厂
// ============================================================

const JOB: MemoryDistillJob = {
  jobId: "mjd-test-1",
  workspaceId: "ws-1",
  trigger: "cron",
  window: { from: "2026-09-02T00:00:00.000Z", to: "2026-09-03T00:00:00.000Z" },
  tierScope: ["agent", "project", "org"],
}

interface MemRow {
  id: string
  workspaceId: string
  type: string
  content: string
  summary: string
  confidence: number
  source: string
  tags: string
  version: number
}

function mem(over: Partial<MemRow> & { id: string }): MemRow {
  return {
    workspaceId: "ws-1",
    type: "short",
    content: "常规记忆内容",
    summary: "摘要",
    confidence: 0.8,
    source: "agent",
    tags: JSON.stringify(["deploy"]),
    version: 1,
    ...over,
  }
}

const SUBMITTED_RESULT = {
  contractVersion: "0.1.0",
  draftId: "sld-new-1",
  reviewPath: "uirr-five-layer",
  status: "submitted",
  approvalCheckpointId: "acp-new-1",
} as const

const REJECTED_RESULT = {
  contractVersion: "0.1.0",
  draftId: "forge-rejected-abc",
  reviewPath: "uirr-five-layer",
  status: "rejected-precheck",
  reason: "uirr-duplicate:L2 已存在同名待审草稿",
} as const

describe("M11 B3: MemoryDistillService 启发式提炼流水线", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsRestrictedContent.mockReturnValue(false)
    mockProcessForgeInput.mockResolvedValue(SUBMITTED_RESULT)
    ;(prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation(
      async (ops: unknown[]) => ops,
    )
  })

  it("tier 承载:tierScope 仅 session → 零 finding、零扫描、degradedTo 双留痕", async () => {
    const { result, forgeOutcomes } = await MemoryDistillService.runDistillForWorkspace(
      { ...JOB, tierScope: ["session"] },
      { actor: "system:test", traceId: "tr-1" },
    )

    expect(result.status).toBe("completed")
    expect(result.findings).toHaveLength(0)
    expect(result.promotedMemoryIds).toHaveLength(0)
    expect(result.tokensConsumed).toBe(0)
    expect(result.degradedTo).toContain("memory-distill:session-tier-no-table-carrier")
    expect(result.degradedTo).toContain("memory-distill:heuristic-only")
    expect(forgeOutcomes).toHaveLength(0)
    expect(prisma.memory.findMany).not.toHaveBeenCalled()
  })

  it("契约先校验:window 缺失 datetime 格式 → 抛 ZodError", async () => {
    await expect(
      MemoryDistillService.runDistillForWorkspace(
        { ...JOB, window: { from: "not-a-date", to: "2026-09-03T00:00:00.000Z" } },
        { actor: "system:test", traceId: "tr-1" },
      ),
    ).rejects.toThrow()
    expect(prisma.memory.findMany).not.toHaveBeenCalled()
  })

  it("隐私规则5:tags 约定标记 restricted 记忆被排除并留痕(内容正则未命中)", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "m-restricted", tags: JSON.stringify(["deploy", "sensitivity:restricted"]) }),
      mem({ id: "m-1" }),
      mem({ id: "m-2" }),
      mem({ id: "m-3" }),
    ])

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.degradedTo).toContain(
      "memory-distill:restricted-evidence-excluded:m-restricted",
    )
    const pattern = result.findings.find((f) => f.kind === "pattern")
    expect(pattern).toBeDefined()
    // restricted 记忆不得进入任何证据引用
    expect(pattern?.evidenceMemoryIds).not.toContain("m-restricted")
  })

  it("隐私规则5:内容凭据形态兜底(经 SkillForgeService.isRestrictedContent)排除", async () => {
    mockIsRestrictedContent.mockImplementation((text: string) =>
      text.includes("__SECRET__"),
    )
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "m-leak", content: "数据库口令 __SECRET__ 已轮转" }),
      mem({ id: "m-1" }),
      mem({ id: "m-2" }),
      mem({ id: "m-3" }),
    ])

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.degradedTo).toContain("memory-distill:restricted-evidence-excluded:m-leak")
    const pattern = result.findings.find((f) => f.kind === "pattern")
    expect(pattern?.evidenceMemoryIds).not.toContain("m-leak")
  })

  it("启发式 A pattern:同主题 3 条证据聚合,confidence=0.65,扫描条件含窗口/active/未冻结", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "m-1" }),
      mem({ id: "m-2" }),
      mem({ id: "m-3" }),
    ])

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(prisma.memory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-1",
          status: "active",
          frozen: false,
          createdAt: { gte: new Date(JOB.window.from), lte: new Date(JOB.window.to) },
        }),
      }),
    )

    const pattern = result.findings.find((f) => f.kind === "pattern")
    expect(pattern).toBeDefined()
    expect(pattern?.statement).toContain("deploy")
    expect(pattern?.statement).toContain("3 次")
    expect(pattern?.evidenceMemoryIds).toEqual(["m-1", "m-2", "m-3"])
    expect(pattern?.confidence).toBeCloseTo(0.65, 5)
    expect(result.status).toBe("completed")
  })

  it("启发式 A:同主题仅 2 条证据 → 不产出 pattern(宁缺毋滥)", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "m-1" }),
      mem({ id: "m-2" }),
    ])

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.findings.find((f) => f.kind === "pattern")).toBeUndefined()
  })

  it("隐私规则2:user-explicit 记忆可作 pattern 证据,但不参与晋升、不参与 skill 候选", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "u-1", source: "user-explicit", content: "请每次部署前跑冒烟测试,失败了要重试" }),
      mem({ id: "u-2", source: "user-explicit", content: "部署失败要回滚并重试" }),
      mem({ id: "u-3", source: "user-explicit", content: "部署报错先看日志" }),
    ])

    const { result, forgeOutcomes } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    // 证据引用 OK(pattern 用全量 analyzable 池)
    const pattern = result.findings.find((f) => f.kind === "pattern")
    expect(pattern?.evidenceMemoryIds).toEqual(["u-1", "u-2", "u-3"])
    // 但不得自动固化技能(用户指令只能走 user-instruction 信号)
    expect(result.findings.find((f) => f.kind === "skill-candidate")).toBeUndefined()
    expect(mockProcessForgeInput).not.toHaveBeenCalled()
    expect(forgeOutcomes).toHaveLength(0)
    // 也不得自动晋升(user-explicit 不被 distillation 裁剪/改写/晋升)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(result.promotedMemoryIds).toHaveLength(0)
  })

  it("启发式 B skill-candidate:失败信号 ≥2 → 携带 SkillForgeInput 并联动 Forge(submitted)", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "f-1", content: "部署失败需要重试" }),
      mem({ id: "f-2", content: "接口报错 timeout 需 fallback" }),
      mem({ id: "n-1", content: "无异常的普通记录" }),
    ])

    const { result, forgeOutcomes } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    const candidate = result.findings.find((f) => f.kind === "skill-candidate")
    expect(candidate).toBeDefined()
    expect(candidate?.evidenceMemoryIds).toEqual(["f-1", "f-2"])
    expect(candidate?.skillProposal).toBeDefined()
    expect(candidate?.skillProposal?.signals).toEqual([
      "high-frequency-failure",
      "distill-candidate",
    ])
    expect(candidate?.skillProposal?.proposedBy).toBe("system")
    // 骨架红线:仅聚合统计陈述,不复制记忆原文
    expect(candidate?.skillProposal?.proposedContent).not.toContain("部署失败需要重试")
    expect(candidate?.skillProposal?.proposedContent).toContain("审批通过前不参与任何执行")

    expect(mockProcessForgeInput).toHaveBeenCalledTimes(1)
    expect(mockProcessForgeInput).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", proposedBy: "system" }),
      "system:test",
    )
    expect(forgeOutcomes).toHaveLength(1)
    expect(forgeOutcomes[0].forgeResult.status).toBe("submitted")
    expect(forgeOutcomes[0].findingId).toBe(candidate?.findingId)
    expect(result.status).toBe("completed")
  })

  it("Forge 联动:rejected-precheck 计入 outcomes 并留痕,不影响 completed", async () => {
    mockProcessForgeInput.mockResolvedValue(REJECTED_RESULT)
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "f-1", content: "任务失败 error" }),
      mem({ id: "f-2", content: "再次失败 fail" }),
    ])

    const { result, forgeOutcomes } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(forgeOutcomes).toHaveLength(1)
    expect(forgeOutcomes[0].forgeResult.status).toBe("rejected-precheck")
    expect(result.degradedTo.some((d) => d.startsWith("skill-forge:rejected-precheck:"))).toBe(
      true,
    )
    expect(result.status).toBe("completed")
  })

  it("Forge 联动抛错 → 失败隔离,status=partial,degradedTo 留痕", async () => {
    mockProcessForgeInput.mockRejectedValue(new Error("审批点创建失败"))
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "f-1", content: "任务失败 error" }),
      mem({ id: "f-2", content: "再次失败 fail" }),
    ])

    const { result, forgeOutcomes } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(forgeOutcomes).toHaveLength(0)
    expect(result.status).toBe("partial")
    expect(
      result.degradedTo.some((d) => d.startsWith("skill-forge:error:") && d.includes("审批点创建失败")),
    ).toBe(true)
  })

  it("启发式 C insight:short ≥5 产出 insight,证据中的 short 全部晋升为 mid", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "s-1", tags: JSON.stringify([]), content: "无主题标签" }),
      mem({ id: "s-2", tags: JSON.stringify([]), content: "无主题标签" }),
      mem({ id: "s-3", tags: JSON.stringify([]), content: "无主题标签" }),
      mem({ id: "s-4", tags: JSON.stringify([]), content: "无主题标签" }),
      mem({ id: "s-5", tags: JSON.stringify([]), content: "无主题标签" }),
    ])

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    const insight = result.findings.find((f) => f.kind === "insight")
    expect(insight).toBeDefined()
    expect(insight?.evidenceMemoryIds).toHaveLength(5)
    expect(result.promotedMemoryIds).toHaveLength(5)

    // 晋升 = $transaction[update(type=mid + version increment) + revision(reason KCL)]
    expect(prisma.$transaction).toHaveBeenCalledTimes(5)
    expect(prisma.memory.update).toHaveBeenCalledWith({
      where: { id: "s-1" },
      data: { type: "mid", version: { increment: 1 } },
    })
    expect(prisma.memoryRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        memoryId: "s-1",
        version: 2,
        reason: "m11-distill-promote: short→mid",
        editedBy: "system:test",
      }),
    })
  })

  it("晋升上限:PROMOTE_LIMIT=20,超出部分留痕 promote-limit-reached", async () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      mem({ id: `s-${i}`, tags: JSON.stringify(["bulk-topic"]) }),
    )
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(rows)

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.promotedMemoryIds).toHaveLength(20)
    expect(result.degradedTo).toContain("memory-distill:promote-limit-reached")
    expect(prisma.$transaction).toHaveBeenCalledTimes(20)
  })

  it("晋升仅限 distillable + short:mid 类型证据不重复晋升,单条失败留痕继续", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      mem({ id: "m-mid", type: "mid" }), // 非 short → 跳过
      mem({ id: "m-2" }),
      mem({ id: "m-3" }),
      mem({ id: "m-4" }),
    ])
    ;(prisma.$transaction as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("txn deadlock"))
      .mockImplementation(async (ops: unknown[]) => ops)

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.promotedMemoryIds).toEqual(["m-3", "m-4"])
    expect(result.status).toBe("partial")
    expect(result.degradedTo).toContain("memory-distill:promote-error:m-2")
  })

  it("契约形状:结果含 contractVersion/jobId/tokensConsumed=0 且 findings ≤ 50", async () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      mem({ id: `m-${i}`, tags: JSON.stringify([`topic-${i}`]) }),
    )
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(rows)

    const { result } = await MemoryDistillService.runDistillForWorkspace(JOB, {
      actor: "system:test",
      traceId: "tr-1",
    })

    expect(result.contractVersion).toBe("0.1.0")
    expect(result.jobId).toBe("mjd-test-1")
    expect(result.tokensConsumed).toBe(0)
    expect(result.findings.length).toBeLessThanOrEqual(50)
  })

  it("buildSkillMd:name 归一化稳定(跨批次同名供预检3去重),含 SOP 补充引导", () => {
    const md1 = MemoryDistillService.buildSkillMd("Deploy Rollback", 3)
    const md2 = MemoryDistillService.buildSkillMd("deploy rollback", 7)
    expect(md1).toContain("name: distill-deploy-rollback")
    expect(md2).toContain("name: distill-deploy-rollback")
    expect(md1).toContain("3 条")
    expect(md1.startsWith("---\n")).toBe(true)
    expect(md1).toContain("审批通过前不参与任何执行")
  })
})
