import { describe, it, expect, vi, beforeEach } from "vitest"
import { scanCaseTimeouts } from "../case-timeout-scanner"

const mocks = vi.hoisted(() => ({
  caseFindMany: vi.fn(),
  signalFindUnique: vi.fn(),
  signalCreate: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCase: {
      findMany: (...a: unknown[]) => mocks.caseFindMany(...a),
    },
    orrixCaseSignal: {
      findUnique: (...a: unknown[]) => mocks.signalFindUnique(...a),
      create: (...a: unknown[]) => mocks.signalCreate(...a),
    },
  },
}))

describe("scanCaseTimeouts（N4 收口）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.caseFindMany.mockResolvedValue([])
    mocks.signalFindUnique.mockResolvedValue(null)
    mocks.signalCreate.mockResolvedValue({ signalId: "sig-1" })
  })

  it("无超时 Case → scanned=0 signaled=0", async () => {
    const r = await scanCaseTimeouts(new Date("2026-08-14T00:00:00.000Z"))
    expect(r).toEqual({ scanned: 0, signaled: 0 })
  })

  it("超时 Case → 产 timeout Signal", async () => {
    mocks.caseFindMany.mockResolvedValue([{ caseId: "case-1", deadlineAt: new Date("2026-08-13T00:00:00.000Z") }])
    const r = await scanCaseTimeouts(new Date("2026-08-14T00:00:00.000Z"))
    expect(r.scanned).toBe(1)
    expect(r.signaled).toBe(1)
    expect(mocks.signalCreate).toHaveBeenCalledTimes(1)
    const arg = mocks.signalCreate.mock.calls[0][0].data
    expect(arg.type).toBe("timeout")
    expect(arg.caseId).toBe("case-1")
  })

  it("重复扫描 → 幂等去重（signaled=0）", async () => {
    mocks.caseFindMany.mockResolvedValue([{ caseId: "case-1", deadlineAt: new Date("2026-08-13T00:00:00.000Z") }])
    mocks.signalFindUnique.mockResolvedValue({ idempotencyKey: "existing" })
    const r = await scanCaseTimeouts(new Date("2026-08-14T00:00:00.000Z"))
    expect(r.signaled).toBe(0)
    expect(mocks.signalCreate).not.toHaveBeenCalled()
  })
})
