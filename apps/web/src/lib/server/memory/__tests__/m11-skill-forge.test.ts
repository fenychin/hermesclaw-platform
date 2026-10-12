/**
 * M11 B3 回归测试:SkillForgeService 三级预检 + L5 接线
 *
 * 验证:
 * 1. 契约先校验:违反 SkillForgeInputSchema 的输入抛 ZodError
 * 2. 预检 1(隐私 §4 规则5):proposedContent 命中凭据形态 → rejected-precheck,零落库
 * 3. 预检 2(UIRR L5):Skill 资产库同名 → rejected-precheck
 * 4. 预检 3(UIRR L2):待审草稿同名优先比对(跨批次 rationale 变化不漏判)
 *    + rationale 全等兜底(无 frontmatter name 时)
 * 5. 接线:预检通过 → recordSkillDraftTrigger(sourceSkillId="__new__",
 *    预生成 acp- 审批点)→ SkillForgeResult submitted
 *
 * 测试策略(与 route.p0-fix.test.ts 一致):
 * - Mock prisma / MemoryService / logger
 * - event-contracts 不 mock,真实 zod 校验参与断言
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock 依赖
// ============================================================

const mockRecordSkillDraftTrigger = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findFirst: vi.fn(),
    },
    learnedSkillDraft: {
      findMany: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/memory-service", () => ({
  MemoryService: {
    recordSkillDraftTrigger: (...args: unknown[]) => mockRecordSkillDraftTrigger(...args),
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
import { SkillForgeService } from "../skill-forge-service"
import { prisma } from "@/lib/prisma"
import type { SkillForgeInput } from "@orrix/agent-os/event-contracts"

// ============================================================
// 测试用例
// ============================================================

const VALID_CONTENT = [
  "---",
  "name: distill-deploy-rollback",
  "description: 测试技能骨架",
  "---",
  "",
  "# 部署回滚(候选)",
].join("\n")

const baseInput: SkillForgeInput = {
  workspaceId: "ws-1",
  signals: ["high-frequency-failure"],
  evidence: { occurrences: 3 },
  proposedContent: VALID_CONTENT,
  rationale: "失败信号聚合,建议沉淀为技能草稿",
  proposedBy: "system" as const,
}

describe("M11 B3: SkillForgeService 三级预检 + L5 接线", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(prisma.skill.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(prisma.learnedSkillDraft.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([])
    mockRecordSkillDraftTrigger.mockResolvedValue("sld-new-1")
  })

  it("契约先校验:signals 为空数组 → 抛 ZodError,不触碰任何依赖", async () => {
    await expect(
      SkillForgeService.processForgeInput({ ...baseInput, signals: [] }),
    ).rejects.toThrow()
    expect(prisma.skill.findFirst).not.toHaveBeenCalled()
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("契约先校验:proposedContent 为空白 → 抛 ZodError", async () => {
    await expect(
      SkillForgeService.processForgeInput({ ...baseInput, proposedContent: "   " }),
    ).rejects.toThrow()
  })

  it("预检 1(隐私):proposedContent 命中凭据形态 → rejected-precheck,零落库", async () => {
    const result = await SkillForgeService.processForgeInput({
      ...baseInput,
      proposedContent: `${VALID_CONTENT}\n配置: password: hunter2secret`,
    })

    expect(result.status).toBe("rejected-precheck")
    expect(result.reason).toContain("privacy")
    expect(result.draftId).toMatch(/^forge-rejected-/)
    expect(result.reviewPath).toBe("uirr-five-layer")
    // 拒绝不产生任何落库:不查 Skill 库、不查待审草稿、不写 draft
    expect(prisma.skill.findFirst).not.toHaveBeenCalled()
    expect(prisma.learnedSkillDraft.findMany).not.toHaveBeenCalled()
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("预检 1(隐私):sk- 形态长 token → rejected-precheck", async () => {
    const result = await SkillForgeService.processForgeInput({
      ...baseInput,
      proposedContent: `${VALID_CONTENT}\nkey: sk-abcdefghij1234567890ABCD`,
    })
    expect(result.status).toBe("rejected-precheck")
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("预检 2(UIRR L5):Skill 资产库同名 → rejected-precheck,不查待审草稿", async () => {
    ;(prisma.skill.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "sk-existing",
    })

    const result = await SkillForgeService.processForgeInput(baseInput)

    expect(result.status).toBe("rejected-precheck")
    expect(result.reason).toContain("uirr-duplicate:L5")
    expect(result.reason).toContain("distill-deploy-rollback")
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("预检 3(UIRR L2):待审草稿同名优先比对 —— rationale 不同仍拒绝(跨批次修复)", async () => {
    ;(prisma.learnedSkillDraft.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        skillDraftId: "sld-pending-1",
        draftContent: VALID_CONTENT, // 同 name: distill-deploy-rollback
        rationale: "检测到 7 条失败记忆,与本次 3 条不同", // rationale 全等必不成立
      },
    ])

    const result = await SkillForgeService.processForgeInput(baseInput)

    expect(result.status).toBe("rejected-precheck")
    expect(result.reason).toContain("uirr-duplicate:L2")
    expect(result.reason).toContain("sld-pending-1")
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("预检 3(UIRR L2):无 frontmatter name 时 rationale 全等兜底", async () => {
    const noNameContent = "# 无 frontmatter 的技能文本"
    ;(prisma.learnedSkillDraft.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        skillDraftId: "sld-pending-2",
        draftContent: "任何内容",
        rationale: baseInput.rationale,
      },
    ])

    const result = await SkillForgeService.processForgeInput({
      ...baseInput,
      proposedContent: noNameContent,
    })

    expect(result.status).toBe("rejected-precheck")
    expect(result.reason).toContain("sld-pending-2")
    expect(mockRecordSkillDraftTrigger).not.toHaveBeenCalled()
  })

  it("预检 3 查询范围:仅 pending_review 且 7 天窗口内", async () => {
    await SkillForgeService.processForgeInput(baseInput)

    expect(prisma.learnedSkillDraft.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-1",
          status: "pending_review",
          createdAt: expect.objectContaining({ gte: expect.any(Date) }),
        }),
      }),
    )
  })

  it("预检全通过 → recordSkillDraftTrigger 接线,__new__ 约定 + 预生成 acp-", async () => {
    const result = await SkillForgeService.processForgeInput(baseInput)

    expect(result.status).toBe("submitted")
    expect(result.draftId).toBe("sld-new-1")
    expect(result.reviewPath).toBe("uirr-five-layer")
    expect(result.approvalCheckpointId).toMatch(/^acp-/)

    expect(mockRecordSkillDraftTrigger).toHaveBeenCalledTimes(1)
    expect(mockRecordSkillDraftTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        sourceSkillId: "__new__",
        trigger: "skill-forge:high-frequency-failure",
        proposedContent: VALID_CONTENT,
        proposedBy: "system",
        actor: "system:skill-forge",
        approvalCheckpointId: result.approvalCheckpointId, // 三方 ID 一致性
      }),
    )
  })

  it("自定义 actor 贯穿接线参数", async () => {
    await SkillForgeService.processForgeInput(baseInput, "agent:hermes-01")

    expect(mockRecordSkillDraftTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ actor: "agent:hermes-01" }),
    )
  })

  it("extractSkillName:解析 frontmatter name / 无 frontmatter 返回 null", () => {
    expect(SkillForgeService.extractSkillName(VALID_CONTENT)).toBe(
      "distill-deploy-rollback",
    )
    expect(SkillForgeService.extractSkillName("# 无 frontmatter")).toBeNull()
    expect(
      SkillForgeService.extractSkillName("---\ndescription: 无 name 字段\n---\n正文"),
    ).toBeNull()
  })

  it("isRestrictedContent:四种凭据形态命中 / 普通文本不命中", () => {
    expect(SkillForgeService.isRestrictedContent("password: abc123")).toBe(true)
    expect(SkillForgeService.isRestrictedContent("token= sk-abcdefghij1234567890")).toBe(
      true,
    )
    expect(
      SkillForgeService.isRestrictedContent(
        "postgres://admin:secret@db.example.com:5432/app",
      ),
    ).toBe(true)
    expect(
      SkillForgeService.isRestrictedContent("-----BEGIN RSA PRIVATE KEY-----"),
    ).toBe(true)
    expect(SkillForgeService.isRestrictedContent("普通部署文档,无任何凭据")).toBe(false)
  })
})
