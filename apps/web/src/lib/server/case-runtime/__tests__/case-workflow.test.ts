import { describe, it, expect, vi, beforeEach } from "vitest"
import { receiveCaseSignal } from "../case-workflow"
import { advanceCase } from "../case-service"

const mocks = vi.hoisted(() => ({
  caseFindUnique: vi.fn(),
  caseUpdate: vi.fn(),
  signalFindUnique: vi.fn(),
  signalCreate: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCase: {
      findUnique: (...a: unknown[]) => mocks.caseFindUnique(...a),
      findFirst: (...a: unknown[]) => mocks.caseFindUnique(...a),
      update: (...a: unknown[]) => mocks.caseUpdate(...a),
    },
    orrixCaseSignal: {
      findUnique: (...a: unknown[]) => mocks.signalFindUnique(...a),
      create: (...a: unknown[]) => mocks.signalCreate(...a),
    },
  },
}))

describe("case-workflow receiveCaseSignal（N4 真实接线）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.caseFindUnique.mockResolvedValue({ caseId: "case-1", status: "WAITING_APPROVAL", currentEpoch: 1 })
    mocks.caseUpdate.mockResolvedValue({ caseId: "case-1", status: "ACTIVE" })
    mocks.signalFindUnique.mockResolvedValue(null)
    mocks.signalCreate.mockResolvedValue({ signalId: "sig-1" })
  })

  it("approval Signal → WAITING_APPROVAL 推进到 ACTIVE", async () => {
    const result = await receiveCaseSignal("case-1", {
      signalId: "sig-1",
      caseId: "case-1",
      type: "approval",
      idempotencyKey: "key-1",
      payload: { approved: true },
    })
    expect(result.deduped).toBe(false)
    expect(result.transition).toBe("approval_approved")
    expect(result.status).toBe("ACTIVE")
    expect(mocks.caseUpdate).toHaveBeenCalledTimes(1)
  })

  it("重复 Signal → deduped，零状态迁移", async () => {
    mocks.signalFindUnique.mockResolvedValue({ idempotencyKey: "key-1" })
    const result = await receiveCaseSignal("case-1", {
      signalId: "sig-1",
      caseId: "case-1",
      type: "approval",
      idempotencyKey: "key-1",
      payload: { approved: true },
    })
    expect(result.deduped).toBe(true)
    expect(result.transition).toBeNull()
    expect(mocks.caseUpdate).not.toHaveBeenCalled()
  })

  it("Case 不存在 → 抛 CaseWorkflowError", async () => {
    mocks.caseFindUnique.mockResolvedValue(null)
    await expect(
      receiveCaseSignal("case-x", { signalId: "s", caseId: "case-x", type: "approval", idempotencyKey: "k", payload: { approved: true } }),
    ).rejects.toMatchObject({ code: "CASE_NOT_FOUND", httpStatus: 404 })
  })

  it("状态机迁移序列与 advanceCase 一致", () => {
    expect(advanceCase("WAITING_APPROVAL", "approval_approved")).toBe("ACTIVE")
    expect(advanceCase("WAITING_EXTERNAL", "external_received")).toBe("ACTIVE")
  })
})
