// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "../audit"
import { getBrief } from "../brief-service"
import { getCampaign } from "../campaign-service"
import { loadGrowthContent } from "../../growth/pack-modules"
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
} from "../../approval"
import {
  analyzeAndStoreReference,
  applyScriptDecision,
  assertScriptGeneratable,
  buildScriptDecisionCheckpointId,
  createScriptDecisionCheckpoint,
  decideScriptViaApproval,
  decideShot,
  generateScript,
  getScript,
  SCRIPT_DECISION_CHECKPOINT_EXPIRY_MS,
  SCRIPT_DECISION_POLICY_SNAPSHOT_VERSION,
  updateScript,
  updateStoryboard,
} from "../script-factory-service"
import { isDurationWithinBudget, storyboardDurationSec, type StoryboardShot } from "../script-contract"
import {
  analyzeReference,
  HOOK_TYPE_KEYS,
  REFERENCE_ANALYZER_VERSION,
  type ReferenceAnalysis,
} from "../reference-analysis"
import { mockScriptProvider, splitDurationSec, type ScriptProvider } from "../script-provider"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    videoScript: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    campaign: { findFirst: vi.fn() },
    brandKit: { findFirst: vi.fn() },
    product: { findFirst: vi.fn() },
    creativeTemplate: { findFirst: vi.fn() },
    asset: { findMany: vi.fn() },
  },
}))
vi.mock("../audit", () => ({ recordContentFactoryAudit: vi.fn() }))
vi.mock("../brief-service", () => ({ getBrief: vi.fn() }))
vi.mock("../campaign-service", () => ({ getCampaign: vi.fn() }))
vi.mock("../../growth/pack-modules", () => ({ loadGrowthContent: vi.fn() }))
vi.mock("../../approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../approval")>()
  return {
    ...actual,
    createApprovalCheckpoint: vi.fn(),
    decideApprovalCheckpoint: vi.fn(),
  }
})

const scriptMock = vi.mocked(prisma.videoScript, true)
const campaignPrismaMock = vi.mocked(prisma.campaign, true)
const brandKitMock = vi.mocked(prisma.brandKit, true)
const productMock = vi.mocked(prisma.product, true)
const templateMock = vi.mocked(prisma.creativeTemplate, true)
const assetMock = vi.mocked(prisma.asset, true)
const auditMock = vi.mocked(recordContentFactoryAudit, true)
const getBriefMock = vi.mocked(getBrief)
const getCampaignMock = vi.mocked(getCampaign)
const loadGrowthMock = vi.mocked(loadGrowthContent)
const createCheckpointMock = vi.mocked(createApprovalCheckpoint)
const decideCheckpointMock = vi.mocked(decideApprovalCheckpoint)

const WS = "ws-test-123"
const ACTOR = "actor-1"
const BRIEF_ID = "brief-1"
const CAMPAIGN_ID = "camp-1"
const SCRIPT_ID = "script-1"
const CHECKPOINT_ID = buildScriptDecisionCheckpointId(SCRIPT_ID)

const BRIEF_ROW = {
  id: BRIEF_ID,
  workspaceId: WS,
  campaignId: CAMPAIGN_ID,
  briefNo: 1,
  status: "approved",
  version: 3,
  creativeAngle: "痛点直击",
  hook: "夏天出门前 3 秒就出汗？",
  keyMessage: "焕采面霜：8 小时长效保湿",
  proof: "真实使用场景：办公室补涂",
  cta: "点击主页立即抢购",
  channelSpec: { channel: "short_video", format: "9:16", durationHint: "15-30s" },
  createdAt: new Date("2026-01-01T00:00:00Z"),
}

const CAMPAIGN_ROW = {
  id: CAMPAIGN_ID,
  workspaceId: WS,
  brandKitId: "bk-1",
  industryPackId: "pack-1",
  name: "秋季大促",
  businessGoal: "conversion",
  targetAudience: "25-35 岁干皮通勤白领",
  productIds: ["prod-1"],
  channels: ["short_video"],
  locale: "zh-CN",
  status: "IN_PRODUCTION",
  version: 1,
  archivedAt: null,
}

const BRANDKIT_ROW = {
  id: "bk-1",
  workspaceId: WS,
  name: "测试品牌",
  toneOfVoice: "professional",
  disallowedTerms: ["违禁词X"],
  sensitiveClaims: [],
  multiLanguageRules: { "zh-CN": ["统一使用敬语口径"], "en-US": ["Always address buyers as 'you'"] },
  version: 2,
  archivedAt: null,
}

const PRODUCT_ROW = {
  id: "prod-1",
  workspaceId: WS,
  name: "焕采面霜",
  sellingPoints: ["8 小时长效保湿"],
  targetUsers: ["干皮通勤族"],
  useCases: ["办公室补涂"],
  cta: "点击主页立即抢购",
  priceRange: "199-299 元",
  version: 3,
  archivedAt: null,
}

const TEMPLATE_ROW = {
  id: "tpl-1",
  workspaceId: WS,
  name: "横版种草模板",
  status: "published",
  version: 4,
  requiredSlots: [{ key: "product_benefit", label: "产品卖点" }],
  optionalSlots: [],
  outputContract: { deliverables: ["video_mp4"] },
  policy: {
    copyright: { noReferenceReplication: true },
    brandPresence: { product_logo_visible: true },
    humanReviewRequired: true,
  },
}

function makeShot(
  overrides: Partial<StoryboardShot> & Pick<StoryboardShot, "shotId" | "durationSec">,
): StoryboardShot {
  return {
    sequence: 1,
    shotType: "scene_demo",
    productVisibility: "full",
    visualDescription: "产品特写：面霜质地延展性展示",
    dialogue: "",
    caption: "焕采面霜，8 小时长效保湿",
    audioInstruction: "轻快品牌 BGM（需授权），人声清晰",
    generationPrompt: "拍摄焕采面霜产品特写，突出保湿质地",
    safeArea: "vertical_full_bleed",
    assetReferences: [],
    approvalStatus: "approved",
    ...overrides,
  }
}

function makeScriptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SCRIPT_ID,
    workspaceId: WS,
    workflowRunId: null,
    personaProfileId: "",
    campaignId: CAMPAIGN_ID,
    briefId: BRIEF_ID,
    templateId: null,
    productId: "prod-1",
    brandKitId: "bk-1",
    language: "zh-CN",
    title: "焕采面霜秋季种草脚本",
    voiceover: "夏天出门前 3 秒就出汗？焕采面霜 8 小时长效保湿。",
    captions: ["开场字幕：夏日脱妆烦恼", "卖点字幕：8 小时长效保湿"],
    publishCopy: "点击主页立即抢购，限时体验价",
    tags: ["护肤", "保湿"],
    storyboard: [
      makeShot({ shotId: "shot-1", sequence: 1, durationSec: 4, shotType: "hook", productVisibility: "partial" }),
      makeShot({ shotId: "shot-2", sequence: 2, durationSec: 22 }),
      makeShot({ shotId: "shot-3", sequence: 3, durationSec: 4, shotType: "cta" }),
    ],
    cta: "点击主页立即抢购",
    platformVariants: {},
    evidenceRefs: [],
    version: "1",
    status: "draft",
    reviewNotes: null,
    targetDurationSec: 30,
    scriptProvider: "mock",
    scriptProviderVersion: "mock-v1",
    referenceAnalysisSnapshot: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  }
}

type StubMode = "clean" | "always-blocked" | "recover"

function makeStubProvider(mode: StubMode): ScriptProvider & { generateDraftCalls: () => number } {
  let calls = 0
  return {
    name: "stub",
    providerVersion: "stub-v1",
    generateDraft(input) {
      calls += 1
      const draft = mockScriptProvider.generateDraft(input)
      if (mode === "always-blocked" || (mode === "recover" && calls === 1)) {
        return { ...draft, title: `${draft.title} 违禁词X` }
      }
      return draft
    },
    generateDraftCalls: () => calls,
  }
}

describe("script-factory-service（M3-A 脚本工厂）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getBriefMock.mockResolvedValue(BRIEF_ROW as never)
    getCampaignMock.mockResolvedValue(CAMPAIGN_ROW as never)
    brandKitMock.findFirst.mockResolvedValue(BRANDKIT_ROW as never)
    productMock.findFirst.mockResolvedValue(PRODUCT_ROW as never)
    campaignPrismaMock.findFirst.mockResolvedValue(CAMPAIGN_ROW as never)
    assetMock.findMany.mockResolvedValue([] as never)
    loadGrowthMock.mockResolvedValue({
      checkProhibitedClaims: () => ({ blocked: false, matched: [] }),
    } as never)
  })

  describe("splitDurationSec（三镜时长确定性拆分）", () => {
    it("30s 拆分为 4/22/4，总和精确等于目标时长", () => {
      expect(splitDurationSec(30)).toEqual([4, 22, 4])
    })

    it("5s 拆分单镜最少 1 秒且总和守恒", () => {
      expect(splitDurationSec(5)).toEqual([1, 3, 1])
    })

    it("3s 下限拆分 1/1/1", () => {
      expect(splitDurationSec(3)).toEqual([1, 1, 1])
    })
  })

  describe("isDurationWithinBudget（±10% 时长预算）", () => {
    it("边界含 30 与 ±10% 上下界（27/30/33）均通过", () => {
      expect(isDurationWithinBudget([{ durationSec: 27 }], 30)).toBe(true)
      expect(isDurationWithinBudget([{ durationSec: 30 }], 30)).toBe(true)
      expect(isDurationWithinBudget([{ durationSec: 33 }], 30)).toBe(true)
    })

    it("超出 ±10%（26/34）拒绝", () => {
      expect(isDurationWithinBudget([{ durationSec: 26 }], 30)).toBe(false)
      expect(isDurationWithinBudget([{ durationSec: 34 }], 30)).toBe(false)
    })

    it("浮点累计误差由 1e-9 容差吸收", () => {
      expect(isDurationWithinBudget([{ durationSec: 0.1 }, { durationSec: 0.2 }], 0.3, 0)).toBe(true)
    })
  })

  describe("analyzeReference（参考解析纯函数）", () => {
    it("输出冻结词表内取值、6 条防复刻约束、16 位 fingerprint 且同输入确定", () => {
      const input = {
        title: "对标视频 A",
        summary: "同行产品演示视频：先抛出干皮痛点，再演示产品质地与持妆效果，结尾引导点击主页",
        transcript: "大家好，今天给大家演示一款面霜",
      }
      const first = analyzeReference(input)
      const second = analyzeReference(input)

      expect(first.analyzerVersion).toBe(REFERENCE_ANALYZER_VERSION)
      expect(HOOK_TYPE_KEYS).toContain(first.hookType)
      expect(first.adaptationConstraints).toHaveLength(6)
      expect(first.adaptationConstraints.every((item) => item.trim().length > 0)).toBe(true)
      expect(first.sourceFingerprint).toMatch(/^[0-9a-f]{16}$/)
      expect(second.sourceFingerprint).toBe(first.sourceFingerprint)
    })

    it("复刻请求命中即 400 REFERENCE_REPLICATION_REQUESTED", () => {
      expect(() => analyzeReference({ title: "对标爆款", summary: "请复刻画面并逐帧还原同款" })).toThrow(
        expect.objectContaining({ errorCode: "REFERENCE_REPLICATION_REQUESTED", httpStatus: 400 }),
      )
    })
  })

  describe("generateScript（生成门禁）", () => {
    it("默认 provider 成功生成：三镜总和 30s、version '1'、draft 状态、low 审计", async () => {
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)

      const result = await generateScript(WS, BRIEF_ID, ACTOR)

      expect(result.status).toBe("generated")
      expect(result.compliance?.blocked).toBe(false)
      expect(result.compliance?.attempt).toBe(1)

      const createArgs = scriptMock.create.mock.calls[0][0]
      expect(createArgs.data).toMatchObject({
        version: "1",
        status: "draft",
        campaignId: CAMPAIGN_ID,
        briefId: BRIEF_ID,
        productId: "prod-1",
        brandKitId: "bk-1",
        templateId: null,
        reviewNotes: null,
        language: "zh-CN",
        targetDurationSec: 30,
        scriptProvider: "mock",
        scriptProviderVersion: "mock-v1",
      })
      const storedShots = createArgs.data.storyboard as unknown as StoryboardShot[]
      expect(storedShots).toHaveLength(3)
      expect(storedShots.every((shot) => shot.approvalStatus === "pending")).toBe(true)
      expect(storyboardDurationSec(storedShots)).toBe(30)
      expect(isDurationWithinBudget(storedShots, 30)).toBe(true)

      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.script.generate",
          entityType: "script",
          riskLevel: "low",
          keyInput: expect.objectContaining({
            briefId: BRIEF_ID,
            campaignId: CAMPAIGN_ID,
            productId: "prod-1",
            provider: "mock@mock-v1",
          }),
        }),
      )
    })

    it("传入 referenceInput 时解析快照随脚本落库（含 6 条约束）", async () => {
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)

      const result = await generateScript(WS, BRIEF_ID, ACTOR, {
        referenceInput: {
          title: "对标视频 A",
          summary: "同行产品演示视频：先痛点后方案，节奏明快",
          transcript: "",
        },
      })

      expect(result.status).toBe("generated")
      const snapshot = scriptMock.create.mock.calls[0][0].data
        .referenceAnalysisSnapshot as unknown as ReferenceAnalysis
      expect(snapshot.analyzerVersion).toBe(REFERENCE_ANALYZER_VERSION)
      expect(snapshot.adaptationConstraints).toHaveLength(6)
      expect(snapshot.sourceFingerprint).toMatch(/^[0-9a-f]{16}$/)
    })

    it("M6 locale 贯通：BrandKit.multiLanguageRules 按 campaign.locale 选取 languageRules 注入 generationPrompt", async () => {
      templateMock.findFirst.mockResolvedValue(TEMPLATE_ROW as never)
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)

      await generateScript(WS, BRIEF_ID, ACTOR, { templateId: "tpl-1" })

      const storedShots = scriptMock.create.mock.calls[0][0].data.storyboard as unknown as StoryboardShot[]
      expect(storedShots[0].generationPrompt).toContain("brand: 测试品牌")
      expect(storedShots[0].generationPrompt).toContain("language_rule: 统一使用敬语口径")
      expect(storedShots[0].generationPrompt).not.toContain("Always address buyers as 'you'")
    })

    it("M6 locale 贯通：multiLanguageRules 缺失或键不匹配时不注入 language_rule 行", async () => {
      templateMock.findFirst.mockResolvedValue(TEMPLATE_ROW as never)
      brandKitMock.findFirst.mockResolvedValue({ ...BRANDKIT_ROW, multiLanguageRules: null } as never)
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)

      await generateScript(WS, BRIEF_ID, ACTOR, { templateId: "tpl-1" })

      const storedShots = scriptMock.create.mock.calls[0][0].data.storyboard as unknown as StoryboardShot[]
      expect(storedShots[0].generationPrompt).toContain("brand: 测试品牌")
      expect(storedShots[0].generationPrompt).not.toContain("language_rule:")
    })

    it.each([
      ["BRIEF 未批准", () => getBriefMock.mockResolvedValue({ ...BRIEF_ROW, status: "draft" } as never), "BRIEF_NOT_APPROVED", 409],
      ["Campaign 不在生产期窗口", () => getCampaignMock.mockResolvedValue({ ...CAMPAIGN_ROW, status: "PLANNED" } as never), "CAMPAIGN_NOT_IN_PRODUCTION", 400],
      ["BrandKit 不存在", () => brandKitMock.findFirst.mockResolvedValue(null as never), "BRANDKIT_NOT_FOUND", 404],
      ["BrandKit 已归档", () => brandKitMock.findFirst.mockResolvedValue({ ...BRANDKIT_ROW, archivedAt: new Date() } as never), "BRANDKIT_ARCHIVED", 409],
      ["Campaign 未关联 Product", () => getCampaignMock.mockResolvedValue({ ...CAMPAIGN_ROW, productIds: [] } as never), "PRODUCT_REQUIRED", 400],
      ["Product 不存在", () => productMock.findFirst.mockResolvedValue(null as never), "PRODUCT_NOT_FOUND", 404],
    ])("门禁：%s 即拒绝且不留库", async (_label, stub, errorCode, httpStatus) => {
      stub()
      await expect(generateScript(WS, BRIEF_ID, ACTOR)).rejects.toMatchObject({ errorCode, httpStatus })
      expect(scriptMock.create).not.toHaveBeenCalled()
      expect(auditMock).not.toHaveBeenCalled()
    })

    it.each([
      ["Template 不存在", () => templateMock.findFirst.mockResolvedValue(null as never), "TEMPLATE_NOT_FOUND", 404],
      ["Template 非 published", () => templateMock.findFirst.mockResolvedValue({ ...TEMPLATE_ROW, status: "draft" } as never), "TEMPLATE_NOT_PUBLISHED", 400],
      ["outputContract 不符合模板合同 schema", () => templateMock.findFirst.mockResolvedValue({ ...TEMPLATE_ROW, outputContract: { requiredSlots: [] } } as never), "TEMPLATE_CONTRACT_INVALID", 400],
    ])("模板门禁：%s 即拒绝", async (_label, stub, errorCode, httpStatus) => {
      stub()
      await expect(generateScript(WS, BRIEF_ID, ACTOR, { templateId: "tpl-1" })).rejects.toMatchObject({
        errorCode,
        httpStatus,
      })
      expect(scriptMock.create).not.toHaveBeenCalled()
    })

    it("合规链两次均命中：status=failed、attempt=2、reviewNotes 留痕、medium 审计", async () => {
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)
      const stub = makeStubProvider("always-blocked")

      const result = await generateScript(WS, BRIEF_ID, ACTOR, {}, stub)

      expect(stub.generateDraftCalls()).toBe(2)
      expect(result.status).toBe("failed")
      expect(result.compliance?.attempt).toBe(2)
      expect(result.compliance?.matched).toContain("违禁词X")
      expect(result.script.status).toBe("failed")

      const createArgs = scriptMock.create.mock.calls[0][0]
      expect(createArgs.data.status).toBe("failed")
      const reviewNotes = JSON.parse(createArgs.data.reviewNotes as string)
      expect(reviewNotes.attempt).toBe(2)
      expect(reviewNotes.matched).toContain("违禁词X")

      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.script.generate",
          riskLevel: "medium",
          metadata: expect.objectContaining({
            status: "failed",
            attempt: 2,
            retried: true,
            blocked: expect.objectContaining({ matched: expect.arrayContaining(["违禁词X"]) }),
          }),
        }),
      )
    })

    it("首次命中重试后合规通过：attempt=2 且正常落 draft", async () => {
      scriptMock.create.mockImplementation(async (args) => ({ ...args.data }) as never)
      const stub = makeStubProvider("recover")

      const result = await generateScript(WS, BRIEF_ID, ACTOR, {}, stub)

      expect(stub.generateDraftCalls()).toBe(2)
      expect(result.status).toBe("generated")
      expect(result.compliance?.attempt).toBe(2)
      expect(result.script.status).toBe("draft")
    })
  })

  describe("updateScript（编辑层门禁）", () => {
    it("成功编辑：version 递增 '2'、仅变更字段写入、low 审计", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      const updated = await updateScript(WS, SCRIPT_ID, ACTOR, {
        title: "焕采面霜秋冬锁水脚本",
        cta: "主页链接领试用装",
      })

      expect(updated.version).toBe("2")
      expect(scriptMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: SCRIPT_ID },
          data: expect.objectContaining({
            version: "2",
            title: "焕采面霜秋冬锁水脚本",
            cta: "主页链接领试用装",
          }),
        }),
      )
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.script.update",
          riskLevel: "low",
          metadata: expect.objectContaining({ fields: ["title", "cta"], version: "2" }),
        }),
      )
    })

    it("编辑文本命中 disallowedTerms：400 SCRIPT_COMPLIANCE_BLOCKED 且 details 携带命中词", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)

      await expect(
        updateScript(WS, SCRIPT_ID, ACTOR, { publishCopy: "全场最便宜违禁词X清仓甩卖" }),
      ).rejects.toMatchObject({
        errorCode: "SCRIPT_COMPLIANCE_BLOCKED",
        httpStatus: 400,
        details: { matched: expect.arrayContaining(["违禁词X"]) },
      })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("非 draft 不可编辑：409 SCRIPT_NOT_EDITABLE", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow({ status: "approved" }) as never)

      await expect(updateScript(WS, SCRIPT_ID, ACTOR, { title: "新标题" })).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_EDITABLE",
        httpStatus: 409,
      })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("所属 Campaign 已归档冻结：409 CAMPAIGN_ARCHIVED", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      campaignPrismaMock.findFirst.mockResolvedValue({ ...CAMPAIGN_ROW, status: "ARCHIVED" } as never)

      await expect(updateScript(WS, SCRIPT_ID, ACTOR, { title: "新标题" })).rejects.toMatchObject({
        errorCode: "CAMPAIGN_ARCHIVED",
        httpStatus: 409,
      })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("脚本不存在或 workflow 域越权：404 SCRIPT_NOT_FOUND", async () => {
      scriptMock.findFirst.mockResolvedValue(null as never)

      await expect(updateScript(WS, SCRIPT_ID, ACTOR, { title: "新标题" })).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_FOUND",
        httpStatus: 404,
      })
    })
  })

  describe("updateStoryboard（分镜整表替换 + 素材授权）", () => {
    it("整表替换：按数组顺序重排 sequence、shot-new-* 重写为确定性 ID、version 递增", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      const updated = await updateStoryboard(WS, SCRIPT_ID, ACTOR, [
        makeShot({ shotId: "shot-new-a", durationSec: 10 }),
        makeShot({ shotId: "shot-new-b", durationSec: 20 }),
      ])

      expect(updated.version).toBe("2")
      const data = scriptMock.update.mock.calls[0][0].data
      const shots = data.storyboard as unknown as StoryboardShot[]
      expect(shots).toHaveLength(2)
      for (const shot of shots) {
        expect(shot.shotId).toMatch(/^shot-[0-9a-f]{8}$/)
      }
      expect(shots.map((shot) => shot.sequence)).toEqual([1, 2])
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({ action: "growth.storyboard.update", riskLevel: "low" }),
      )
    })

    it("引用素材不存在：404 ASSET_NOT_FOUND", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      assetMock.findMany.mockResolvedValue([] as never)

      await expect(
        updateStoryboard(WS, SCRIPT_ID, ACTOR, [
          makeShot({ shotId: "shot-1", durationSec: 10, assetReferences: ["asset-1"] }),
        ]),
      ).rejects.toMatchObject({ errorCode: "ASSET_NOT_FOUND", httpStatus: 404 })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it.each([
      ["已归档素材", { id: "asset-1", archivedAt: new Date(), licenseStatus: "approved" }, "ASSET_ARCHIVED"],
      ["授权未声明素材", { id: "asset-1", archivedAt: null, licenseStatus: "undecided" }, "ASSET_LICENSE_UNDECLARED"],
      ["授权已拒绝素材", { id: "asset-1", archivedAt: null, licenseStatus: "rejected" }, "ASSET_LICENSE_REJECTED"],
    ])("引用%s：400 拒绝", async (_label, assetRow, errorCode) => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      assetMock.findMany.mockResolvedValue([assetRow] as never)

      await expect(
        updateStoryboard(WS, SCRIPT_ID, ACTOR, [
          makeShot({ shotId: "shot-1", durationSec: 10, assetReferences: ["asset-1"] }),
        ]),
      ).rejects.toMatchObject({ errorCode, httpStatus: 400 })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("授权可用素材通过校验并落库", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)
      assetMock.findMany.mockResolvedValue([
        { id: "asset-1", archivedAt: null, licenseStatus: "approved" },
      ] as never)

      const updated = await updateStoryboard(WS, SCRIPT_ID, ACTOR, [
        makeShot({ shotId: "shot-1", durationSec: 10, assetReferences: ["asset-1"] }),
      ])

      expect(updated.version).toBe("2")
      expect(scriptMock.update).toHaveBeenCalled()
    })
  })

  describe("decideShot（单镜头裁决）", () => {
    it("镜头不存在：404 STORYBOARD_SHOT_NOT_FOUND", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)

      await expect(
        decideShot(WS, SCRIPT_ID, "shot-999", ACTOR, { decision: "approved" }),
      ).rejects.toMatchObject({ errorCode: "STORYBOARD_SHOT_NOT_FOUND", httpStatus: 404 })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("批准 shot-1：仅该镜头 approvalStatus 更新、version 递增、low 审计", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      const updated = await decideShot(WS, SCRIPT_ID, "shot-1", ACTOR, {
        decision: "approved",
        reason: "钩子节奏可",
      })

      expect(updated.version).toBe("2")
      const shots = scriptMock.update.mock.calls[0][0].data.storyboard as unknown as StoryboardShot[]
      expect(shots.find((shot) => shot.shotId === "shot-1")?.approvalStatus).toBe("approved")
      expect(shots.find((shot) => shot.shotId === "shot-2")?.approvalStatus).toBe("approved")
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.storyboard.approve",
          riskLevel: "low",
          metadata: expect.objectContaining({ shotId: "shot-1", decision: "approved", reason: "钩子节奏可" }),
        }),
      )
    })
  })

  describe("applyScriptDecision（整体裁决落库）", () => {
    it("draft 批准：status approved、version 递增、medium 审计", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      const updated = await applyScriptDecision(WS, SCRIPT_ID, ACTOR, "approved")

      expect(updated.version).toBe("2")
      expect(scriptMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: SCRIPT_ID },
          data: expect.objectContaining({ status: "approved", version: "2" }),
        }),
      )
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({ action: "growth.script.approve", riskLevel: "medium" }),
      )
    })

    it("同向重复裁决幂等：返回原行且不再落库", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow({ status: "approved" }) as never)

      const result = await applyScriptDecision(WS, SCRIPT_ID, ACTOR, "approved")

      expect(result.status).toBe("approved")
      expect(scriptMock.update).not.toHaveBeenCalled()
      expect(auditMock).not.toHaveBeenCalled()
    })

    it("异向重复裁决：409 SCRIPT_ALREADY_DECIDED", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow({ status: "approved" }) as never)

      await expect(applyScriptDecision(WS, SCRIPT_ID, ACTOR, "rejected")).rejects.toMatchObject({
        errorCode: "SCRIPT_ALREADY_DECIDED",
        httpStatus: 409,
      })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })

    it("rejected 携带理由：reason 落 reviewNotes", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      await applyScriptDecision(WS, SCRIPT_ID, ACTOR, "rejected", "卖点与产品不符")

      expect(scriptMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: SCRIPT_ID },
          data: expect.objectContaining({ status: "rejected", version: "2", reviewNotes: "卖点与产品不符" }),
        }),
      )
    })
  })

  describe("createScriptDecisionCheckpoint（裁决审批点）", () => {
    it("draft 发起成功：checkpointId 固定、L2/medium、7 天过期、inputSnapshot.targetKind=script", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      createCheckpointMock.mockResolvedValue({ id: "acp-1", checkpointId: CHECKPOINT_ID, decision: "pending" } as never)

      const result = await createScriptDecisionCheckpoint(WS, SCRIPT_ID, ACTOR)

      expect(result).toMatchObject({ checkpointId: CHECKPOINT_ID, decision: "pending" })
      expect(createCheckpointMock).toHaveBeenCalledTimes(1)
      const arg = createCheckpointMock.mock.calls[0][0]
      expect(arg).toMatchObject({
        checkpointId: CHECKPOINT_ID,
        workspaceId: WS,
        taskId: null,
        workflowRunId: null,
        proposalId: null,
        triggerReason: ApprovalTriggerReason.BRIEF_DECISION_REVIEW,
        riskLevel: "medium",
        automationLevel: "L2",
        policySnapshotVersion: SCRIPT_DECISION_POLICY_SNAPSHOT_VERSION,
        creator: ACTOR,
        inputSnapshot: {
          targetKind: "script",
          scriptId: SCRIPT_ID,
          campaignId: CAMPAIGN_ID,
          briefId: BRIEF_ID,
          shotCount: 3,
        },
      })
      expect(arg.actionSummary).toContain("3 镜头")
      expect(arg.expiresAt.getTime()).toBeGreaterThanOrEqual(Date.now() + SCRIPT_DECISION_CHECKPOINT_EXPIRY_MS - 60_000)
      expect(arg.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SCRIPT_DECISION_CHECKPOINT_EXPIRY_MS + 60_000)
    })

    it("非 draft 已裁决：409 SCRIPT_ALREADY_DECIDED 且不创建审批点", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow({ status: "approved" }) as never)

      await expect(createScriptDecisionCheckpoint(WS, SCRIPT_ID, ACTOR)).rejects.toMatchObject({
        errorCode: "SCRIPT_ALREADY_DECIDED",
        httpStatus: 409,
      })
      expect(createCheckpointMock).not.toHaveBeenCalled()
    })
  })

  describe("decideScriptViaApproval（ensure-then-decide）", () => {
    it("审批点缺失时幂等补建并重试落决，成功后补偿落库", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)
      createCheckpointMock.mockResolvedValue({ id: "acp-1", checkpointId: CHECKPOINT_ID, decision: "pending" } as never)
      decideCheckpointMock
        .mockRejectedValueOnce(new ApprovalNotFoundError(CHECKPOINT_ID))
        .mockResolvedValueOnce({ id: "acp-1", checkpointId: CHECKPOINT_ID, decision: "approved" } as never)

      const checkpoint = await decideScriptViaApproval(WS, SCRIPT_ID, ACTOR, "approved")

      expect(createCheckpointMock).toHaveBeenCalledTimes(1)
      expect(createCheckpointMock.mock.calls[0][0].checkpointId).toBe(CHECKPOINT_ID)
      expect(decideCheckpointMock).toHaveBeenCalledTimes(2)
      expect(decideCheckpointMock).toHaveBeenNthCalledWith(1, CHECKPOINT_ID, "approved", ACTOR, undefined)
      expect(checkpoint.decision).toBe("approved")
      expect(scriptMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: SCRIPT_ID },
          data: expect.objectContaining({ status: "approved", version: "2" }),
        }),
      )
    })

    it("审批点已决：409 SCRIPT_ALREADY_DECIDED 且不补建", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      decideCheckpointMock.mockRejectedValue(new ApprovalAlreadyDecidedError(CHECKPOINT_ID))

      await expect(decideScriptViaApproval(WS, SCRIPT_ID, ACTOR, "approved")).rejects.toMatchObject({
        errorCode: "SCRIPT_ALREADY_DECIDED",
        httpStatus: 409,
      })
      expect(createCheckpointMock).not.toHaveBeenCalled()
    })

    it("审批点已过期：409 SCRIPT_APPROVAL_EXPIRED", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      decideCheckpointMock.mockRejectedValue(new ApprovalExpiredError(CHECKPOINT_ID))

      await expect(decideScriptViaApproval(WS, SCRIPT_ID, ACTOR, "approved")).rejects.toMatchObject({
        errorCode: "SCRIPT_APPROVAL_EXPIRED",
        httpStatus: 409,
      })
      expect(createCheckpointMock).not.toHaveBeenCalled()
    })
  })

  describe("assertScriptGeneratable（P5 唯一前置断言六层链）", () => {
    it("全门禁通过：整体 approved + 全镜头 approved + 时长达标 + prompt 非空", async () => {
      await expect(
        assertScriptGeneratable(WS, makeScriptRow({ status: "approved", brandKitId: null })),
      ).resolves.toBeUndefined()
    })

    it("第一层：未整体批准 409 SCRIPT_NOT_GENERATABLE（details 含 scriptStatus）", async () => {
      await expect(assertScriptGeneratable(WS, makeScriptRow({ status: "draft" }))).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_GENERATABLE",
        httpStatus: 409,
        details: { scriptId: SCRIPT_ID, scriptStatus: "draft" },
      })
    })

    it("第二层：存在未批准镜头 409（details.pendingShotIds 定位）", async () => {
      const row = makeScriptRow({
        status: "approved",
        brandKitId: null,
        storyboard: [
          makeShot({ shotId: "shot-1", durationSec: 10 }),
          makeShot({ shotId: "shot-2", durationSec: 20, approvalStatus: "pending" }),
        ],
      })

      await expect(assertScriptGeneratable(WS, row)).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_GENERATABLE",
        httpStatus: 409,
        details: { pendingShotIds: ["shot-2(pending)"] },
      })
    })

    it("第三层：时长合计 90s 超出目标 30s 的 ±10% 预算 400", async () => {
      const row = makeScriptRow({
        status: "approved",
        brandKitId: null,
        targetDurationSec: 30,
        storyboard: [
          makeShot({ shotId: "shot-1", durationSec: 30 }),
          makeShot({ shotId: "shot-2", durationSec: 30 }),
          makeShot({ shotId: "shot-3", durationSec: 30 }),
        ],
      })

      await expect(assertScriptGeneratable(WS, row)).rejects.toMatchObject({
        errorCode: "STORYBOARD_DURATION_BUDGET_EXCEEDED",
        httpStatus: 400,
        details: { totalDurationSec: 90, targetDurationSec: 30 },
      })
    })

    it("第四层：generationPrompt 为空 409（details.emptyPromptShotIds 定位）", async () => {
      const row = makeScriptRow({
        status: "approved",
        brandKitId: null,
        storyboard: [makeShot({ shotId: "shot-1", durationSec: 30, generationPrompt: "" })],
      })

      await expect(assertScriptGeneratable(WS, row)).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_GENERATABLE",
        httpStatus: 409,
        details: { emptyPromptShotIds: ["shot-1"] },
      })
    })

    it("第五层：引用已归档素材 400 ASSET_ARCHIVED", async () => {
      assetMock.findMany.mockResolvedValue([
        { id: "asset-1", archivedAt: new Date(), licenseStatus: "approved" },
      ] as never)
      const row = makeScriptRow({
        status: "approved",
        brandKitId: null,
        storyboard: [makeShot({ shotId: "shot-1", durationSec: 30, assetReferences: ["asset-1"] })],
      })

      await expect(assertScriptGeneratable(WS, row)).rejects.toMatchObject({
        errorCode: "ASSET_ARCHIVED",
        httpStatus: 400,
      })
    })

    it("第六层：合规最后防线 400 SCRIPT_COMPLIANCE_BLOCKED", async () => {
      const row = makeScriptRow({ status: "approved", brandKitId: "bk-1", title: "违禁词X大促销脚本" })

      await expect(assertScriptGeneratable(WS, row)).rejects.toMatchObject({
        errorCode: "SCRIPT_COMPLIANCE_BLOCKED",
        httpStatus: 400,
        details: { matched: expect.arrayContaining(["违禁词X"]) },
      })
    })
  })

  describe("analyzeAndStoreReference（参考解析落库）", () => {
    it("成功解析：快照与 version 递增落库、low 审计、返回 analysis", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)
      scriptMock.update.mockImplementation(async (args) => ({ ...makeScriptRow(), ...args.data }) as never)

      const { script: updated, analysis } = await analyzeAndStoreReference(WS, SCRIPT_ID, ACTOR, {
        title: "对标视频 A",
        summary: "同行产品演示视频：先抛出干皮痛点，再演示质地与持妆效果，结尾引导点击主页",
        transcript: "大家好，今天给大家演示一款面霜",
      })

      expect(updated.version).toBe("2")
      expect(analysis.adaptationConstraints).toHaveLength(6)
      expect(analysis.analyzerVersion).toBe(REFERENCE_ANALYZER_VERSION)
      expect(scriptMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: SCRIPT_ID },
          data: expect.objectContaining({ referenceAnalysisSnapshot: expect.anything(), version: "2" }),
        }),
      )
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.reference.analyze",
          riskLevel: "low",
          keyInput: expect.objectContaining({ scriptId: SCRIPT_ID, sourceFingerprint: analysis.sourceFingerprint }),
        }),
      )
    })

    it("复刻请求：400 REFERENCE_REPLICATION_REQUESTED 且不落库", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow() as never)

      await expect(
        analyzeAndStoreReference(WS, SCRIPT_ID, ACTOR, { title: "对标爆款", summary: "直接复刻画面，逐帧还原" }),
      ).rejects.toMatchObject({ errorCode: "REFERENCE_REPLICATION_REQUESTED", httpStatus: 400 })
      expect(scriptMock.update).not.toHaveBeenCalled()
      expect(auditMock).not.toHaveBeenCalled()
    })

    it("非 draft 不可解析：409 SCRIPT_NOT_EDITABLE", async () => {
      scriptMock.findFirst.mockResolvedValue(makeScriptRow({ status: "approved" }) as never)

      await expect(
        analyzeAndStoreReference(WS, SCRIPT_ID, ACTOR, { summary: "产品演示视频" }),
      ).rejects.toMatchObject({ errorCode: "SCRIPT_NOT_EDITABLE", httpStatus: 409 })
      expect(scriptMock.update).not.toHaveBeenCalled()
    })
  })

  describe("getScript（域隔离读取）", () => {
    it("workflow 域行（status null 不匹配过滤条件）一律 404，且查询强制 status 非 null", async () => {
      scriptMock.findFirst.mockResolvedValue(null as never)

      await expect(getScript(WS, SCRIPT_ID)).rejects.toMatchObject({
        errorCode: "SCRIPT_NOT_FOUND",
        httpStatus: 404,
      })
      expect(scriptMock.findFirst).toHaveBeenCalledWith({
        where: expect.objectContaining({ id: SCRIPT_ID, workspaceId: WS, status: { not: null } }),
      })
    })
  })
})
