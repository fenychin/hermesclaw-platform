/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Growth Pack 服务层 E2E 集成测试（CC-14 生产化）
 *
 * 覆盖 service 层治理门禁（mock Prisma，非纯逻辑，验证 service 编排）：
 *   1. sendTestEmail 审批门（无有效 approval 不执行）
 *   2. sendTestEmail 压制名单（命中即拒绝）
 *   3. generateAndStoreScript 无 Persona / 无证据拒绝
 *   4. generateShotCandidates 预算熔断
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({
  approvalCheckpointFindFirst: vi.fn(),
  complianceProfileFindFirst: vi.fn(),
  outreachDraftFindFirst: vi.fn(),
  personaProfileFindFirst: vi.fn(),
  icpProfileFindFirst: vi.fn(),
  videoScriptFindFirst: vi.fn(),
  renderProfileFindFirst: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: { findFirst: (...a: any[]) => mocks.approvalCheckpointFindFirst(...a) },
    complianceProfile: { findFirst: (...a: any[]) => mocks.complianceProfileFindFirst(...a) },
    outreachDraft: { findFirst: (...a: any[]) => mocks.outreachDraftFindFirst(...a) },
    personaProfile: { findFirst: (...a: any[]) => mocks.personaProfileFindFirst(...a) },
    icpProfile: { findFirst: (...a: any[]) => mocks.icpProfileFindFirst(...a) },
    videoScript: { findFirst: (...a: any[]) => mocks.videoScriptFindFirst(...a) },
    renderProfile: { findFirst: (...a: any[]) => mocks.renderProfileFindFirst(...a) },
  },
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: any[]) => mocks.writeAuditLog(...a),
}))

import { sendTestEmail } from "../outreach-service"
import { generateAndStoreScript } from "../script-service"
import { generateShotCandidates } from "../shot-service"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("sendTestEmail 审批门 + 压制（CC-4 E2E）", () => {
  it("无有效审批不执行：检查点未批准 → 抛错", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue({ decision: "pending" })
    await expect(
      sendTestEmail("ws-1", "u-1", {
        draftId: "draft-1",
        approvalCheckpointId: "acp-1",
        to: "good@ok.com",
        workflowRunId: "run-1",
        idempotencyKey: "idem-1",
      }, async (i) => ({ receiptId: "r-1", taskId: i.idempotencyKey, workflowRunId: i.workflowRunId, connectorId: "email.send", idempotencyKey: i.idempotencyKey, outcome: "success", executedAt: new Date().toISOString(), response: {}, version: "1.0.0" })),
    ).rejects.toThrow(/未批准/)
  })

  it("检查点不存在 → 抛错", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue(null)
    await expect(
      sendTestEmail("ws-1", "u-1", {
        draftId: "draft-1", approvalCheckpointId: "acp-1", to: "good@ok.com", workflowRunId: "run-1", idempotencyKey: "idem-1",
      }, async () => ({ receiptId: "r", taskId: "t", workflowRunId: "r", connectorId: "c", idempotencyKey: "i", outcome: "success", executedAt: new Date().toISOString(), response: {}, version: "1.0.0" })),
    ).rejects.toThrow(/未批准/)
  })

  it("压制名单命中 → 拒绝发送", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue({ decision: "approved" })
    mocks.complianceProfileFindFirst.mockResolvedValue({ suppressionList: ["@blocked.com"] })
    mocks.outreachDraftFindFirst.mockResolvedValue({ subject: "s", body: "b", humanEdited: null })
    await expect(
      sendTestEmail("ws-1", "u-1", {
        draftId: "draft-1", approvalCheckpointId: "acp-1", to: "user@blocked.com", workflowRunId: "run-1", idempotencyKey: "idem-1",
      }, async () => ({ receiptId: "r", taskId: "t", workflowRunId: "r", connectorId: "c", idempotencyKey: "i", outcome: "success", executedAt: new Date().toISOString(), response: {}, version: "1.0.0" })),
    ).rejects.toThrow(/压制/)
  })
})

describe("generateAndStoreScript 门禁（CC-6 E2E）", () => {
  const base = { personaProfileId: "p-1", productAssets: ["a"], evidenceRefs: ["e-1"] }

  it("无 Persona 拒绝", async () => {
    mocks.personaProfileFindFirst.mockResolvedValue(null)
    await expect(generateAndStoreScript("ws-1", "u-1", base)).rejects.toThrow(/Persona/)
  })

  it("无证据拒绝", async () => {
    mocks.personaProfileFindFirst.mockResolvedValue({ id: "p-1", name: "x", type: "founder", styleTags: [] })
    await expect(generateAndStoreScript("ws-1", "u-1", { ...base, evidenceRefs: [] })).rejects.toThrow(/evidenceRefs/)
  })
})

describe("generateShotCandidates 预算熔断（CC-10 E2E）", () => {
  it("预估成本超 maxCostPerRun → 熔断抛错", async () => {
    mocks.videoScriptFindFirst.mockResolvedValue({ id: "s-1", storyboard: Array.from({ length: 8 }, (_, i) => ({ shotId: `shot-${i}`, durationSec: 3.75 })) })
    mocks.renderProfileFindFirst.mockResolvedValue({ id: "r-1", provider: "p", model: "m", unitPrice: 2, maxCostPerRun: 30 })
    await expect(
      generateShotCandidates("ws-1", "u-1", { scriptId: "s-1", renderProfileId: "r-1", candidatesPerShot: 3 }),
    ).rejects.toThrow(/熔断/)
  })
})
