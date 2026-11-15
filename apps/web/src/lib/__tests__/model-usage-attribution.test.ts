// @vitest-environment node
/**
 * recordModelUsage A4 归因键补全测试（2026-10-25）
 *
 * [长期红线] 断言要点：
 *   1. 调用方未传 campaignId 时，按 (userId, workspaceId) 反查 TESTER 绑定补全
 *      campaignId/bindingId —— 使账户用量 / 使用轨迹获得按 campaign 真实归因；
 *   2. 调用方显式传入 campaignId 时不反查（尊重显式归因）；
 *   3. 无绑定 → 不写归因键（记录照常落库）；
 *   4. 反查失败（DB 异常）→ 记录照常落库（归因补全绝不阻断主链路）；
 *   5. (userId, workspaceId) 结果 TTL 缓存：同键二次调用不再反查。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  recordCreate: vi.fn(),
  ledgerCreate: vi.fn(),
  bindingFindFirst: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: mocks.transaction,
    testerWorkspaceBinding: { findFirst: mocks.bindingFindFirst },
  },
}))

import { recordModelUsage } from "../server/model-usage"

function txMock() {
  return {
    modelUsageRecord: { create: mocks.recordCreate },
    creditLedger: { create: mocks.ledgerCreate },
  }
}

function baseEntry(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: "ws-t-1",
    userId: "u-1",
    provider: "openai",
    model: "gpt-5",
    inputTokens: 100,
    outputTokens: 50,
    source: "智能对话",
    ...overrides,
  }
}

async function flushAsync(): Promise<void> {
  await vi.waitFor(() => {
    expect(mocks.recordCreate).toHaveBeenCalled()
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  const tx = txMock()
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx))
  mocks.recordCreate.mockResolvedValue({ id: "rec-1" })
  mocks.ledgerCreate.mockResolvedValue({})
})

describe("recordModelUsage A4 归因补全", () => {
  it("未传 campaignId → 反查绑定并写入 campaignId/bindingId", async () => {
    mocks.bindingFindFirst.mockResolvedValue({ bindingId: "b-1", campaignId: "camp-1" })

    recordModelUsage(baseEntry())
    await flushAsync()

    expect(mocks.bindingFindFirst).toHaveBeenCalledWith({
      where: { userId: "u-1", workspaceId: "ws-t-1" },
      orderBy: [{ status: "asc" }, { boundAt: "desc" }],
      select: { bindingId: true, campaignId: true },
    })
    const data = mocks.recordCreate.mock.calls[0][0].data
    expect(data.campaignId).toBe("camp-1")
    expect(data.bindingId).toBe("b-1")
  })

  it("显式传入 campaignId → 不反查、不覆盖", async () => {
    recordModelUsage(baseEntry({ campaignId: "camp-explicit", bindingId: "b-explicit" }))
    await flushAsync()

    expect(mocks.bindingFindFirst).not.toHaveBeenCalled()
    const data = mocks.recordCreate.mock.calls[0][0].data
    expect(data.campaignId).toBe("camp-explicit")
    expect(data.bindingId).toBe("b-explicit")
  })

  it("无绑定 → 记录照常落库且不带归因键", async () => {
    mocks.bindingFindFirst.mockResolvedValue(null)

    recordModelUsage(baseEntry({ userId: "u-none", workspaceId: "ws-x" }))
    await flushAsync()

    const data = mocks.recordCreate.mock.calls[0][0].data
    expect(data.campaignId).toBeUndefined()
    expect(data.bindingId).toBeUndefined()
  })

  it("反查异常 → 记录照常落库（归因补全不阻断主链路）", async () => {
    mocks.bindingFindFirst.mockRejectedValue(new Error("db down"))

    recordModelUsage(baseEntry({ userId: "u-err", workspaceId: "ws-err" }))
    await flushAsync()

    expect(mocks.recordCreate).toHaveBeenCalled()
    const data = mocks.recordCreate.mock.calls[0][0].data
    expect(data.campaignId).toBeUndefined()
  })

  it("(userId, workspaceId) 结果 TTL 缓存：同键二次调用不再反查", async () => {
    // 独立键：模块级缓存跨用例共享，避免与前序用例的 u-1:ws-t-1 冲突
    const entry = baseEntry({ userId: "u-cache", workspaceId: "ws-cache" })
    mocks.bindingFindFirst.mockResolvedValue({ bindingId: "b-cache", campaignId: "camp-cache" })

    recordModelUsage(entry)
    await flushAsync()
    recordModelUsage(entry)
    await vi.waitFor(() => expect(mocks.recordCreate).toHaveBeenCalledTimes(2))

    expect(mocks.bindingFindFirst).toHaveBeenCalledTimes(1)
    const second = mocks.recordCreate.mock.calls[1][0].data
    expect(second.campaignId).toBe("camp-cache")
    expect(second.bindingId).toBe("b-cache")
  })

  it("零 token 调用不落库", () => {
    recordModelUsage(baseEntry({ inputTokens: 0, outputTokens: 0 }))
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
