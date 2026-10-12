// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import { generateBriefs } from "../strategy-service"
import { mockStrategyProvider, type StrategyProvider } from "../strategy-provider"
import { recordContentFactoryAudit } from "../audit"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findFirst: vi.fn(),
    },
    brandKit: {
      findFirst: vi.fn(),
    },
    product: {
      findMany: vi.fn(),
    },
    creativeTemplate: {
      findFirst: vi.fn(),
    },
    creativeBrief: {
      count: vi.fn(),
      create: vi.fn(),
    },
  },
}))

vi.mock("../audit", () => ({
  recordContentFactoryAudit: vi.fn(),
}))

const campaignMock = vi.mocked(prisma.campaign, true)
const brandKitMock = vi.mocked(prisma.brandKit, true)
const productMock = vi.mocked(prisma.product, true)
const templateMock = vi.mocked(prisma.creativeTemplate, true)
const briefMock = vi.mocked(prisma.creativeBrief, true)
const audit = vi.mocked(recordContentFactoryAudit, true)

const CAMPAIGN_ROW = {
  id: "camp-1",
  workspaceId: "ws-test-123",
  brandKitId: "bk-1",
  industryPackId: "pack-1",
  name: "秋季大促",
  businessGoal: "conversion",
  targetAudience: null,
  productIds: ["prod-1"],
  channels: ["short_video"],
  locale: "zh-CN",
  status: "DRAFT",
  version: 1,
  archivedAt: null,
}

const BRANDKIT_ROW = {
  id: "bk-1",
  workspaceId: "ws-test-123",
  name: "测试品牌",
  toneOfVoice: "professional",
  disallowedTerms: ["最便宜"],
  sensitiveClaims: [],
  version: 2,
  archivedAt: null,
}

const PRODUCT_ROW = {
  id: "prod-1",
  workspaceId: "ws-test-123",
  name: "焕采面霜",
  sellingPoints: ["8 小时长效保湿"],
  targetUsers: ["干皮通勤族"],
  useCases: ["办公室补涂"],
  cta: null,
  priceRange: "199-299 元",
  version: 3,
  archivedAt: null,
}

const TEMPLATE_ROW = {
  id: "tpl-1",
  workspaceId: "ws-test-123",
  status: "published",
  version: 5,
}

function mockDepsHappy() {
  campaignMock.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
  brandKitMock.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
  productMock.findMany.mockResolvedValue([PRODUCT_ROW] as never)
  briefMock.count.mockResolvedValue(0)
  briefMock.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    return { id: `brief-${args.data.briefNo}`, ...args.data } as never
  })
}

type StubMode = "clean" | "always-blocked" | "recover"

/** 可控 stub Provider：模拟 LLM 偶发违规（忽略 avoidTerms），驱动合规拦截链 */
function makeStubProvider(mode: StubMode): StrategyProvider {
  let calls = 0
  return {
    name: "stub",
    providerVersion: "stub-v1",
    generateDrafts(input) {
      calls += 1
      const drafts = mockStrategyProvider.generateDrafts(input)
      if (mode === "always-blocked" || (mode === "recover" && calls === 1)) {
        return drafts.map((draft) => ({ ...draft, hook: `${draft.hook} 最便宜` }))
      }
      return drafts
    },
  }
}

describe("strategy-service.generateBriefs（M2-B 策略编排）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("正常生成：3 条 draft 落库 + briefNo 顺延 + 四版本追溯快照 + low 审计", async () => {
    mockDepsHappy()

    const result = await generateBriefs("ws-test-123", "camp-1", "user-1")

    expect(result.status).toBe("generated")
    expect(briefMock.create).toHaveBeenCalledTimes(3)
    const firstData = briefMock.create.mock.calls[0][0].data
    expect(firstData.status).toBe("draft")
    expect(firstData.briefNo).toBe(1)
    expect(firstData.campaignId).toBe("camp-1")
    expect(firstData.workspaceId).toBe("ws-test-123")
    expect(firstData.strategyProvider).toBe("mock")
    expect(firstData.strategyProviderVersion).toBe("mock-v1")
    expect(firstData.inputProductVersion).toBe(3)
    expect(firstData.inputBrandKitVersion).toBe(2)
    expect(firstData.templateVersion).toBeNull()
    expect(briefMock.create.mock.calls[1][0].data.briefNo).toBe(2)
    expect(briefMock.create.mock.calls[2][0].data.briefNo).toBe(3)

    expect(audit).toHaveBeenCalledTimes(1)
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.brief.generate",
        actorId: "user-1",
        entityType: "campaign",
        entityId: "camp-1",
        keyInput: { campaignId: "camp-1", provider: "mock@mock-v1", templateId: null },
        metadata: expect.objectContaining({ status: "generated", attempt: 1, retried: false }),
        riskLevel: "low",
      }),
    )
  })

  it("briefNo 基于既有草案数顺延（重跑不撞唯一约束）", async () => {
    mockDepsHappy()
    briefMock.count.mockResolvedValue(3)

    await generateBriefs("ws-test-123", "camp-1", "user-1")

    const briefNos = briefMock.create.mock.calls.map((call) => call[0].data.briefNo)
    expect(briefNos).toEqual([4, 5, 6])
  })

  it("显式 templateId：校验 published 状态并快照 templateId + templateVersion", async () => {
    mockDepsHappy()
    templateMock.findFirst.mockResolvedValue(TEMPLATE_ROW as never)

    const result = await generateBriefs("ws-test-123", "camp-1", "user-1", {
      templateId: "tpl-1",
    })

    expect(result.status).toBe("generated")
    const firstData = briefMock.create.mock.calls[0][0].data
    expect(firstData.templateId).toBe("tpl-1")
    expect(firstData.templateVersion).toBe(5)
    expect(templateMock.findFirst).toHaveBeenCalledWith({
      where: { id: "tpl-1", workspaceId: "ws-test-123" },
    })
  })

  it("campaign 非 DRAFT/PLANNED：400 CAMPAIGN_NOT_GENERATABLE", async () => {
    campaignMock.findFirst.mockResolvedValue({ ...CAMPAIGN_ROW, status: "IN_PRODUCTION" } as never)

    await expect(generateBriefs("ws-test-123", "camp-1", "user-1")).rejects.toMatchObject({
      errorCode: "CAMPAIGN_NOT_GENERATABLE",
      httpStatus: 400,
    })
    expect(briefMock.create).not.toHaveBeenCalled()
  })

  it("BrandKit 缺失 404 / 已归档 409", async () => {
    campaignMock.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    brandKitMock.findFirst.mockResolvedValue(null)

    await expect(generateBriefs("ws-test-123", "camp-1", "user-1")).rejects.toMatchObject({
      errorCode: "BRANDKIT_NOT_FOUND",
      httpStatus: 404,
    })

    brandKitMock.findFirst.mockResolvedValue({ ...BRANDKIT_ROW, archivedAt: new Date() } as never)

    await expect(generateBriefs("ws-test-123", "camp-1", "user-1")).rejects.toMatchObject({
      errorCode: "BRANDKIT_ARCHIVED",
      httpStatus: 409,
    })
    expect(briefMock.create).not.toHaveBeenCalled()
  })

  it("关联 Product 缺失：404 PRODUCT_NOT_FOUND", async () => {
    campaignMock.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    brandKitMock.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
    productMock.findMany.mockResolvedValue([])

    await expect(generateBriefs("ws-test-123", "camp-1", "user-1")).rejects.toMatchObject({
      errorCode: "PRODUCT_NOT_FOUND",
      httpStatus: 404,
    })
  })

  it("templateId 不存在 404 / 非 published 400", async () => {
    mockDepsHappy()
    templateMock.findFirst.mockResolvedValue(null)

    await expect(
      generateBriefs("ws-test-123", "camp-1", "user-1", { templateId: "tpl-x" }),
    ).rejects.toMatchObject({ errorCode: "TEMPLATE_NOT_FOUND", httpStatus: 404 })

    templateMock.findFirst.mockResolvedValue({ ...TEMPLATE_ROW, status: "draft" } as never)

    await expect(
      generateBriefs("ws-test-123", "camp-1", "user-1", { templateId: "tpl-1" }),
    ).rejects.toMatchObject({ errorCode: "TEMPLATE_NOT_PUBLISHED", httpStatus: 400 })
  })

  it("Provider 草案数量不足 3：500 STRATEGY_PROVIDER_INVALID", async () => {
    mockDepsHappy()
    const badProvider: StrategyProvider = {
      name: "stub",
      providerVersion: "stub-v1",
      generateDrafts: () => mockStrategyProvider.generateDrafts({
        campaign: { name: "x", businessGoal: "conversion", targetAudience: null, channels: [] },
        brandKit: { name: "x" },
        products: [],
      }).slice(0, 2),
    }

    await expect(
      generateBriefs("ws-test-123", "camp-1", "user-1", {}, badProvider),
    ).rejects.toMatchObject({ errorCode: "STRATEGY_PROVIDER_INVALID", httpStatus: 500 })
  })

  it("合规拦截链：第一次命中 → 重试后通过 → briefs=draft + 审计标记 retried", async () => {
    mockDepsHappy()
    const recovering = makeStubProvider("recover")

    const result = await generateBriefs("ws-test-123", "camp-1", "user-1", {}, recovering)

    expect(result.status).toBe("generated")
    expect(briefMock.create).toHaveBeenCalledTimes(3)
    const firstData = briefMock.create.mock.calls[0][0].data
    expect(firstData.status).toBe("draft")
    expect(firstData.complianceResult).toMatchObject({ blocked: false, attempt: 2 })
    expect(firstData.hook).not.toContain("最便宜")
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.brief.generate",
        riskLevel: "low",
        metadata: expect.objectContaining({ retried: true, attempt: 2 }),
      }),
    )
  })

  it("合规拦截链：重试一次仍命中 → 3 条 failed 留痕 + medium 审计（验收增补第 2 条）", async () => {
    mockDepsHappy()
    const alwaysBlocked = makeStubProvider("always-blocked")

    const result = await generateBriefs("ws-test-123", "camp-1", "user-1", {}, alwaysBlocked)

    expect(result.status).toBe("failed")
    expect(result.compliance?.matched).toContain("最便宜")
    expect(briefMock.create).toHaveBeenCalledTimes(3)
    const firstData = briefMock.create.mock.calls[0][0].data
    expect(firstData.status).toBe("failed")
    expect(firstData.complianceResult).toMatchObject({
      blocked: true,
      matched: ["最便宜"],
      attempt: 2,
    })
    expect(audit).toHaveBeenCalledTimes(1)
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "growth.brief.generate",
        riskLevel: "medium",
        metadata: expect.objectContaining({
          status: "failed",
          attempt: 2,
          retried: true,
        }),
      }),
    )
  })
})
