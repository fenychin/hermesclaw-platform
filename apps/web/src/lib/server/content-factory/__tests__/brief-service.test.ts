// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import { recordContentFactoryAudit } from "../audit"
import {
  applyBriefDecision,
  getBrief,
  listBriefs,
  updateBrief,
  updateBriefInputSchema,
} from "../brief-service"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    creativeBrief: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    campaign: { findFirst: vi.fn() },
  },
}))
vi.mock("../audit", () => ({ recordContentFactoryAudit: vi.fn() }))

const briefMock = vi.mocked(prisma.creativeBrief, true)
const campaignMock = vi.mocked(prisma.campaign, true)
const audit = vi.mocked(recordContentFactoryAudit, true)

const BRIEF_ROW = {
  id: "brief-1",
  workspaceId: "ws-test-123",
  campaignId: "camp-1",
  briefNo: 1,
  status: "draft",
  version: 1,
  creativeAngle: "痛点直击",
  hook: "还在为干燥烦恼？",
  keyMessage: "焕采面霜：8 小时长效保湿",
  proof: "真实使用场景：办公室补涂",
  cta: "立即购买",
  riskNotes: "注意价格承诺",
  channelSpec: { channel: "short_video", format: "9:16", durationHint: "15-30s" },
  createdAt: new Date("2026-01-01T00:00:00Z"),
}

const CAMPAIGN_ROW = { id: "camp-1", workspaceId: "ws-test-123", status: "PLANNED" }

describe("brief-service（M2-B 草案人工裁决）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe("listBriefs", () => {
    it("无 campaignId：按 createdAt desc 排序，仅 workspaceId 过滤", async () => {
      briefMock.findMany.mockResolvedValue([BRIEF_ROW])

      const rows = await listBriefs("ws-test-123")

      expect(rows).toHaveLength(1)
      expect(briefMock.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123" },
        orderBy: { createdAt: "desc" },
      })
    })

    it("带 campaignId：追加过滤并切换为 briefNo asc 排序", async () => {
      briefMock.findMany.mockResolvedValue([BRIEF_ROW])

      await listBriefs("ws-test-123", { campaignId: "camp-1", status: "draft" })

      expect(briefMock.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws-test-123", campaignId: "camp-1", status: "draft" },
        orderBy: { briefNo: "asc" },
      })
    })
  })

  describe("getBrief", () => {
    it("命中返回草案行", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)

      const row = await getBrief("ws-test-123", "brief-1")

      expect(row.id).toBe("brief-1")
      expect(briefMock.findFirst).toHaveBeenCalledWith({ where: { id: "brief-1", workspaceId: "ws-test-123" } })
    })

    it("未命中抛 404 BRIEF_NOT_FOUND", async () => {
      briefMock.findFirst.mockResolvedValue(null)

      await expect(getBrief("ws-test-123", "brief-x")).rejects.toMatchObject({
        errorCode: "BRIEF_NOT_FOUND",
        httpStatus: 404,
      })
    })
  })

  describe("updateBrief", () => {
    it("正常编辑：draft + 非 ARCHIVED Campaign → 更新字段 + version 递增 + growth.brief.update 审计", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)
      campaignMock.findFirst.mockResolvedValue(CAMPAIGN_ROW)
      const UPDATED = { ...BRIEF_ROW, hook: "新 hook", version: 2 }
      briefMock.update.mockResolvedValue(UPDATED)

      const row = await updateBrief("ws-test-123", "brief-1", "user-1", { hook: "新 hook", cta: "马上下单" })

      expect(row.version).toBe(2)
      const updateCall = briefMock.update.mock.calls[0][0]
      expect(updateCall.where).toEqual({ id: "brief-1" })
      expect(updateCall.data).toEqual({
        hook: "新 hook",
        cta: "马上下单",
        version: { increment: 1 },
      })
      expect(audit).toHaveBeenCalledTimes(1)
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "growth.brief.update",
          actorId: "user-1",
          entityType: "brief",
          entityId: "brief-1",
          keyInput: { briefId: "brief-1", campaignId: "camp-1", fields: ["hook", "cta", "version"].filter((f) => f !== "version") },
          riskLevel: "low",
        }),
      )
    })

    it("非 draft 状态不可编辑：approved 抛 409 BRIEF_NOT_EDITABLE 且零写零审计", async () => {
      briefMock.findFirst.mockResolvedValue({ ...BRIEF_ROW, status: "approved" })

      await expect(updateBrief("ws-test-123", "brief-1", "user-1", { hook: "x" })).rejects.toMatchObject({
        errorCode: "BRIEF_NOT_EDITABLE",
        httpStatus: 409,
      })
      expect(briefMock.update).not.toHaveBeenCalled()
      expect(audit).not.toHaveBeenCalled()
    })

    it("failed 合规留痕同样不可编辑", async () => {
      briefMock.findFirst.mockResolvedValue({ ...BRIEF_ROW, status: "failed" })

      await expect(updateBrief("ws-test-123", "brief-1", "user-1", { hook: "x" })).rejects.toMatchObject({
        errorCode: "BRIEF_NOT_EDITABLE",
        httpStatus: 409,
      })
    })

    it("所属 Campaign 已归档：抛 409 CAMPAIGN_ARCHIVED", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)
      campaignMock.findFirst.mockResolvedValue({ ...CAMPAIGN_ROW, status: "ARCHIVED" })

      await expect(updateBrief("ws-test-123", "brief-1", "user-1", { hook: "x" })).rejects.toMatchObject({
        errorCode: "CAMPAIGN_ARCHIVED",
        httpStatus: 409,
      })
      expect(briefMock.update).not.toHaveBeenCalled()
    })

    it("所属 Campaign 不存在：抛 404 CAMPAIGN_NOT_FOUND", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)
      campaignMock.findFirst.mockResolvedValue(null)

      await expect(updateBrief("ws-test-123", "brief-1", "user-1", { hook: "x" })).rejects.toMatchObject({
        errorCode: "CAMPAIGN_NOT_FOUND",
        httpStatus: 404,
      })
    })
  })

  describe("applyBriefDecision", () => {
    it("draft → approved：更新状态并乐观递增", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)
      const DECIDED = { ...BRIEF_ROW, status: "approved", version: 2 }
      briefMock.update.mockResolvedValue(DECIDED)

      const row = await applyBriefDecision("ws-test-123", "brief-1", "approved")

      expect(row.status).toBe("approved")
      expect(briefMock.update).toHaveBeenCalledWith({
        where: { id: "brief-1" },
        data: { status: "approved", version: { increment: 1 } },
      })
    })

    it("draft → rejected：更新状态为 rejected", async () => {
      briefMock.findFirst.mockResolvedValue(BRIEF_ROW)
      briefMock.update.mockResolvedValue({ ...BRIEF_ROW, status: "rejected", version: 2 })

      await applyBriefDecision("ws-test-123", "brief-1", "rejected")

      expect(briefMock.update).toHaveBeenCalledWith({
        where: { id: "brief-1" },
        data: { status: "rejected", version: { increment: 1 } },
      })
    })

    it("幂等：已 approved 再次 approved 直接返回原行，不重复更新", async () => {
      briefMock.findFirst.mockResolvedValue({ ...BRIEF_ROW, status: "approved" })

      const row = await applyBriefDecision("ws-test-123", "brief-1", "approved")

      expect(row.status).toBe("approved")
      expect(briefMock.update).not.toHaveBeenCalled()
    })

    it("冲突：已 approved 再 rejected 抛 409 BRIEF_ALREADY_DECIDED", async () => {
      briefMock.findFirst.mockResolvedValue({ ...BRIEF_ROW, status: "approved" })

      await expect(applyBriefDecision("ws-test-123", "brief-1", "rejected")).rejects.toMatchObject({
        errorCode: "BRIEF_ALREADY_DECIDED",
        httpStatus: 409,
      })
      expect(briefMock.update).not.toHaveBeenCalled()
    })
  })

  describe("updateBriefInputSchema", () => {
    it("空 PATCH 被拒绝，至少一个字段可通过", () => {
      expect(updateBriefInputSchema.safeParse({}).success).toBe(false)
      expect(updateBriefInputSchema.safeParse({ hook: "新 hook" }).success).toBe(true)
      expect(updateBriefInputSchema.safeParse({ creativeAngle: "  " }).success).toBe(false)
    })
  })
})
