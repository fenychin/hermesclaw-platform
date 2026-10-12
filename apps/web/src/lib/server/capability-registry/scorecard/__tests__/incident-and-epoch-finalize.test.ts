/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 能力事故写入方 + Epoch 终态质量回填单测（N5 follow-up）
 */
import { describe, it, expect, vi } from "vitest"
import { recordCapabilityIncident } from "../incident"
import { deriveEpochQuality, finalizeEpoch } from "../../../case-runtime/epoch-finalize"

const mocks = vi.hoisted(() => ({
  auditedRegistryWrite: vi.fn(),
  epochUpdateMany: vi.fn(),
  checkpointFindFirst: vi.fn(),
  checkpointUpdate: vi.fn(),
}))

vi.mock("../../fail-closed-audit", () => ({
  auditedRegistryWrite: (...a: any[]) => mocks.auditedRegistryWrite(...a),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    orrixCaseEpoch: { updateMany: (...a: any[]) => mocks.epochUpdateMany(...a) },
    orrixCaseCheckpoint: {
      findFirst: (...a: any[]) => mocks.checkpointFindFirst(...a),
      update: (...a: any[]) => mocks.checkpointUpdate(...a),
    },
  },
}))

describe("recordCapabilityIncident（事故写入方）", () => {
  it("合法事故 → 写 capability.incident.<type> 审计（fail-closed）", async () => {
    mocks.auditedRegistryWrite.mockResolvedValue(undefined)
    await recordCapabilityIncident(
      { workspaceId: "ws-1", actorId: "admin" },
      { implementationId: "impl.a", capabilityId: "cap.a", type: "security", reason: "越权访问" },
    )
    expect(mocks.auditedRegistryWrite).toHaveBeenCalledTimes(1)
    const arg = mocks.auditedRegistryWrite.mock.calls[0][0]
    expect(arg.audit.eventType).toBe("capability.incident.security")
    expect(arg.platform.riskLevel).toBe("high")
  })

  it("非法事故类型 → 抛错", async () => {
    await expect(
      recordCapabilityIncident(
        { workspaceId: "ws-1", actorId: "admin" },
        { implementationId: "impl.a", type: "not-a-real-type", reason: "x" },
      ),
    ).rejects.toThrow(/INVALID_INCIDENT_TYPE/)
  })

  it("reason 为空 → 抛错", async () => {
    await expect(
      recordCapabilityIncident(
        { workspaceId: "ws-1", actorId: "admin" },
        { implementationId: "impl.a", type: "security", reason: "" },
      ),
    ).rejects.toThrow(/INCIDENT_REASON_REQUIRED/)
  })
})

describe("deriveEpochQuality（纯函数）", () => {
  const ok = (nodeId: string) => ({ nodeId, status: "success" as const, output: {}, evidenceRefs: ["ev-1"], metrics: {}, failureReason: null })
  const bad = (nodeId: string) => ({ nodeId, status: "failed" as const, output: {}, evidenceRefs: [], metrics: {}, failureReason: "x" })

  it("全成功 → completed=true，quality=1", () => {
    const r = deriveEpochQuality([ok("n1"), ok("n2")])
    expect(r.completed).toBe(true)
    expect(r.quality).toBe(1)
  })

  it("一成功一失败 → completed=false，quality=0.5", () => {
    const r = deriveEpochQuality([ok("n1"), bad("n2")])
    expect(r.completed).toBe(false)
    expect(r.quality).toBe(0.5)
  })
})

describe("finalizeEpoch（终态回填）", () => {
  it("写 epoch 终态 + 回填 checkpoint 质量", async () => {
    mocks.epochUpdateMany.mockResolvedValue({ count: 1 })
    mocks.checkpointFindFirst.mockResolvedValue({
      checkpointId: "ckpt-1",
      contextSnapshot: { taskId: "t-1", nodeCount: 1 },
    })
    mocks.checkpointUpdate.mockResolvedValue(undefined)

    const r = await finalizeEpoch({
      caseId: "case-1",
      epochNo: 1,
      nodeResults: [
        { nodeId: "n1", status: "success", output: {}, evidenceRefs: ["ev-1"], metrics: {}, failureReason: null },
      ],
    })
    expect(r.completed).toBe(true)
    expect(r.quality).toBe(1)
    expect(mocks.epochUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "COMPLETED" } }),
    )
    const updateArg = mocks.checkpointUpdate.mock.calls[0][0]
    expect(updateArg.data.contextSnapshot.quality).toBe(1)
  })
})
