// @vitest-environment node
/**
 * 使用轨迹聚合服务测试（2026-10-25）
 *
 * [长期红线] 断言要点：
 *   1. 归因范围 = campaign 绑定的 (userId, workspaceId) 对（与 account-usage 兜底口径一致）；
 *   2. 时间线合并 LLM 记录（ModelUsageRecord）与工具事件（AuditLog 执行类动作），
 *      按 time desc 排序并截断 limit；
 *   3. 用户标识输出 maskedEmail（P3-S1：不返回明文邮箱）；
 *   4. summary 聚合（token 总量 / LLM 次数 / 工具次数 / 积分 / 最近活跃 / 按模型 / 按用户）；
 *   5. 无绑定 → 空轨迹（不可归因即不可见，不误报其他工作区数据）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  bindingFindMany: vi.fn(),
  userFindMany: vi.fn(),
  usageFindMany: vi.fn(),
  usageAggregate: vi.fn(),
  usageGroupByModel: vi.fn(),
  usageGroupByUser: vi.fn(),
  auditFindMany: vi.fn(),
  auditCount: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    testerWorkspaceBinding: { findMany: mocks.bindingFindMany },
    user: { findMany: mocks.userFindMany },
    modelUsageRecord: {
      findMany: mocks.usageFindMany,
      aggregate: mocks.usageAggregate,
      groupBy: mocks.usageGroupByModel,
    },
    auditLog: { findMany: mocks.auditFindMany, count: mocks.auditCount },
  },
}))

import { getCampaignUsageTrail } from "../usage-trail"

const BINDINGS = [
  {
    bindingId: "b-1",
    userId: "u-1",
    workspaceId: "ws-t-1",
    status: "ACTIVE",
    boundAt: new Date("2026-10-01T00:00:00Z"),
  },
  {
    bindingId: "b-2",
    userId: "u-2",
    workspaceId: "ws-t-2",
    status: "REVOKED",
    boundAt: new Date("2026-09-15T00:00:00Z"),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.bindingFindMany.mockResolvedValue(BINDINGS)
  mocks.userFindMany.mockResolvedValue([
    { id: "u-1", email: "alice@example.com" },
    { id: "u-2", email: "bob@test.cn" },
  ])
  mocks.usageFindMany.mockResolvedValue([
    {
      id: "m-2",
      createdAt: new Date("2026-10-20T10:00:00Z"),
      userId: "u-1",
      model: "gpt-5",
      product: "Chat",
      source: "智能对话",
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      creditsUsed: 1.5,
      latencyMs: 1200,
    },
    {
      id: "m-1",
      createdAt: new Date("2026-10-19T09:00:00Z"),
      userId: "u-2",
      model: "deepseek-v3",
      product: "Chat",
      source: null,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      creditsUsed: 0.1,
      latencyMs: 800,
    },
  ])
  mocks.usageAggregate.mockResolvedValue({
    _count: { _all: 2 },
    _sum: { totalTokens: 165, creditsUsed: 1.6 },
  })
  mocks.usageGroupByModel.mockImplementation(async (args: { by: string[] }) => {
    if (args.by.includes("userId")) {
      return [
        { userId: "u-1", _count: { _all: 1 }, _sum: { totalTokens: 150, creditsUsed: 1.5 } },
      ]
    }
    return [
      { model: "gpt-5", _count: { _all: 1 }, _sum: { totalTokens: 150 } },
      { model: "deepseek-v3", _count: { _all: 1 }, _sum: { totalTokens: 15 } },
    ]
  })
  mocks.usageGroupByUser.mockResolvedValue([
    { userId: "u-1", _count: { _all: 1 }, _sum: { totalTokens: 150, creditsUsed: 1.5 } },
  ])
  mocks.auditFindMany.mockResolvedValue([
    {
      id: "a-1",
      createdAt: new Date("2026-10-21T08:00:00Z"),
      actor: "u-1",
      action: "connector.execute",
      detail: "HTTP Connector POST /api/quotes",
    },
  ])
  mocks.auditCount.mockResolvedValue(1)
})

describe("getCampaignUsageTrail", () => {
  it("归因范围与掩码：绑定 (userId, workspaceId) 对 + maskedEmail（无明文）", async () => {
    const r = await getCampaignUsageTrail({ campaignId: "camp-1", days: 30, limit: 200 })

    const usageWhere = mocks.usageFindMany.mock.calls[0][0]
    expect(usageWhere.where.OR).toEqual([
      { userId: "u-1", workspaceId: "ws-t-1" },
      { userId: "u-2", workspaceId: "ws-t-2" },
    ])
    // 时间窗口（毫秒级抖动容差）
    const expectedSince = Date.now() - 30 * 86_400_000
    expect(
      Math.abs(usageWhere.where.createdAt.gte.getTime() - expectedSince),
    ).toBeLessThan(5_000)

    // 工具事件查询：workspaceId ∈ 绑定 ws、actor ∈ 绑定用户、仅执行类动作
    const auditWhere = mocks.auditFindMany.mock.calls[0][0]
    expect(auditWhere.where.workspaceId).toEqual({ in: ["ws-t-1", "ws-t-2"] })
    expect(auditWhere.where.actor).toEqual({ in: ["u-1", "u-2"] })
    expect(auditWhere.where.action).toEqual({
      in: ["connector.execute", "model.route", "task.dispatch"],
    })

    // 掩码：任何输出都不得包含明文邮箱
    const serialized = JSON.stringify(r)
    expect(serialized).not.toContain("alice@example.com")
    expect(serialized).not.toContain("bob@test.cn")
    expect(r.bindings[0].maskedEmail).toBe("al***@example.com")
  })

  it("时间线合并 LLM 与工具事件，按时间倒序；summary 聚合正确", async () => {
    const r = await getCampaignUsageTrail({ campaignId: "camp-1", days: 30, limit: 200 })

    expect(r.timeline.map((t) => t.id)).toEqual(["a-1", "m-2", "m-1"])
    const llm = r.timeline[1]
    expect(llm.kind).toBe("llm")
    expect(llm.model).toBe("gpt-5")
    expect(llm.totalTokens).toBe(150)
    const tool = r.timeline[0]
    expect(tool.kind).toBe("tool")
    expect(tool.toolAction).toBe("connector.execute")

    expect(r.summary.totalTokens).toBe(165)
    expect(r.summary.llmCalls).toBe(2)
    expect(r.summary.toolCalls).toBe(1)
    expect(r.summary.creditsUsed).toBe(1.6)
    expect(r.summary.lastActiveAt).toBe("2026-10-21T08:00:00.000Z")
    expect(r.summary.byModel[0]).toEqual({ model: "gpt-5", calls: 1, totalTokens: 150 })

    // 按用户汇总：u-1 有 LLM + 工具；u-2 仅有 LLM
    const u1 = r.summary.byUser.find((u) => u.userId === "u-1")!
    expect(u1.llmCalls).toBe(1)
    expect(u1.toolCalls).toBe(1)
    expect(u1.lastActiveAt).toBe("2026-10-21T08:00:00.000Z")
    const u2 = r.summary.byUser.find((u) => u.userId === "u-2")!
    expect(u2.toolCalls).toBe(0)
    expect(u2.lastActiveAt).toBe("2026-10-19T09:00:00.000Z")
  })

  it("limit 截断时间线", async () => {
    const r = await getCampaignUsageTrail({ campaignId: "camp-1", days: 30, limit: 2 })
    expect(r.timeline.length).toBe(2)
  })

  it("无绑定 → 空轨迹（零额外查询）", async () => {
    mocks.bindingFindMany.mockResolvedValue([])
    const r = await getCampaignUsageTrail({ campaignId: "camp-none", days: 30, limit: 200 })
    expect(r.timeline).toEqual([])
    expect(r.summary.totalTokens).toBe(0)
    expect(r.summary.byUser).toEqual([])
    expect(mocks.usageFindMany).not.toHaveBeenCalled()
    expect(mocks.auditFindMany).not.toHaveBeenCalled()
  })
})
