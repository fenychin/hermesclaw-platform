/**
 * 讨论引擎防死亡螺旋专项测试（2026-10-15）[长期红线]
 *
 * 覆盖闸位：
 *  #2 轮次硬上限 / #4 会话级互斥（P2002 → 409）/ #5 token 预算 / #7 重复收敛检测 /
 * #10 人数上限与熔断权限 / 参与者必须是本项目 AGENT 成员
 * （#1 结构性无链式触发 / #3 顺序发言由代码结构保证，注释断言；#6 冷却 / #8 超时 /
 *  #9 纪要为时序行为，由常量与 concludeWithSummary 覆盖）
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} as unknown as import("@/generated/prisma-v3/client").PrismaClient }))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("tester@example.com"),
  createAuditEntry: vi.fn().mockResolvedValue({ id: "audit-1" }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: vi.fn(),
}))

vi.mock("@/lib/server/llm-provider", () => ({
  callLlmText: vi.fn().mockResolvedValue("测试发言内容"),
}))

vi.mock("@/lib/server/model-router", () => ({
  selectModel: vi.fn().mockResolvedValue({ provider: "deepseek", model: "test-model" }),
}))

vi.mock("@orrix/agent-os/adapter", () => ({
  emitEvent: vi.fn(),
}))

import { prisma } from "@/lib/prisma"
import {
  startDiscussion,
  abortDiscussion,
  getDiscussionState,
  similarity,
  roundAgenda,
  parseQueenBrief,
  parseVote,
  formatVoteSection,
  persistConclusionMemory,
  updateMemberDiscussionStats,
  MAX_DISCUSSION_ROUNDS,
  DISCUSSION_MAX_AGENTS,
  DISCUSSION_SESSION_TIMEOUT_MS,
  DISCUSSION_TOKEN_BUDGET,
  NO_NEW_INFO_PHRASE,
} from "@/lib/server/project-discussion-service"
import { sweepTimeoutDiscussions } from "@/lib/server/project-discussion-service"

type PrismaMock = Record<string, Record<string, ReturnType<typeof vi.fn>>>

function setModel(model: string, method: string, impl: ReturnType<typeof vi.fn>) {
  ;(prisma as unknown as PrismaMock)[model] ??= {}
  ;(prisma as unknown as PrismaMock)[model][method] = impl
}

// ─── 闸#7：相似度 ──────────────────────────────────────────────────────────

describe("similarity（闸#7 重复收敛检测）", () => {
  it("完全相同内容 → 相似度 1", () => {
    expect(similarity("建议先核实客户的实际需求再降价", "建议先核实客户的实际需求再降价")).toBe(1)
  })
  it("完全不同内容 → 相似度接近 0", () => {
    expect(similarity("建议降价百分之五", "推荐走海运拼柜降低运费成本")).toBeLessThan(0.3)
  })
  it("无补充短句与长文相似度低（不误判）", () => {
    expect(similarity("建议先核实客户的实际需求再降价", NO_NEW_INFO_PHRASE)).toBeLessThan(0.5)
  })
})

// ─── 闸位常量存在性（防回归删除） ──────────────────────────────────────────

describe("闸位常量 [长期红线]", () => {
  it("轮次硬上限 = 6，人数上限 = 4，超时 = 15min，预算已定义", () => {
    expect(MAX_DISCUSSION_ROUNDS).toBe(6)
    expect(DISCUSSION_MAX_AGENTS).toBe(4)
    expect(DISCUSSION_SESSION_TIMEOUT_MS).toBe(15 * 60_000)
    expect(DISCUSSION_TOKEN_BUDGET).toBeGreaterThan(0)
  })
})

// ─── 发起校验 ──────────────────────────────────────────────────────────────

describe("startDiscussion 校验闸位", () => {
  beforeEach(() => vi.clearAllMocks())

  it("闸#10：参与智能体超过 4 个 → 400", async () => {
    const attempt = startDiscussion("proj-1", "ws-1", {
      topic: "测试",
      participantAgentIds: ["a1", "a2", "a3", "a4", "a5"],
      startedBy: "user-1",
    })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("空话题 → 400；无参与者 → 400", async () => {
    await expect(startDiscussion("proj-1", "ws-1", { topic: "", participantAgentIds: ["a1"], startedBy: "u" })).rejects.toMatchObject({ httpStatus: 400 })
    await expect(startDiscussion("proj-1", "ws-1", { topic: "话题", participantAgentIds: [], startedBy: "u" })).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("参与者不是本项目 AGENT 成员 → 400（防越权上下文注入）", async () => {
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([]))
    const attempt = startDiscussion("proj-1", "ws-1", { topic: "话题", participantAgentIds: ["agent-foreign"], startedBy: "u" })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("多个智能体分配相同模型 → 400（反同质化强制）", async () => {
    const attempt = startDiscussion("proj-1", "ws-1", {
      topic: "话题",
      participantAgentIds: ["a1", "a2"],
      participantModels: {
        a1: { provider: "deepseek", model: "deepseek-v4-pro" },
        a2: { provider: "deepseek", model: "deepseek-v4-pro" },
      },
      startedBy: "u",
    })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("不支持的模型提供方 → 400（google/openai 走 stub 不入讨论池）", async () => {
    const attempt = startDiscussion("proj-1", "ws-1", {
      topic: "话题",
      participantAgentIds: ["a1"],
      participantModels: { a1: { provider: "google", model: "gemini-3.1-pro" } },
      startedBy: "u",
    })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("不同智能体分配不同模型 → 校验通过并落库 participantModels", async () => {
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([{ agentId: "a1" }, { agentId: "a2" }]))
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))
    const createSession = vi.fn().mockResolvedValue({ id: "row-1", sessionId: "disc-1", maxRounds: MAX_DISCUSSION_ROUNDS, status: "running" })
    setModel("projectDiscussionSession", "create", createSession)
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue(null))
    setModel("conversationMessage", "create", vi.fn().mockResolvedValue({}))

    const res = await startDiscussion("proj-1", "ws-1", {
      topic: "话题",
      participantAgentIds: ["a1", "a2"],
      participantModels: {
        a1: { provider: "deepseek", model: "deepseek-v4-pro" },
        a2: { provider: "zai", model: "glm-5.3" },
      },
      startedBy: "u",
    })
    expect(res.sessionId).toMatch(/^disc-/)
    const createArg = createSession.mock.calls[0][0]
    expect(JSON.parse(createArg.data.participantModels)).toEqual({
      a1: { provider: "deepseek", model: "deepseek-v4-pro" },
      a2: { provider: "zai", model: "glm-5.3" },
    })
  })

  it("闸#4：同项目已有 running 讨论（P2002）→ 409", async () => {
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([{ agentId: "a1" }]))
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))
    setModel("projectDiscussionSession", "create", vi.fn().mockRejectedValue({ code: "P2002" }))
    const attempt = startDiscussion("proj-1", "ws-1", { topic: "话题", participantAgentIds: ["a1"], startedBy: "u" })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 409 })
  })

  it("正常发起：创建会话 + 写入话题消息 + 返回讨论标识", async () => {
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([{ agentId: "a1" }]))
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))
    setModel("projectDiscussionSession", "create", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", maxRounds: MAX_DISCUSSION_ROUNDS, status: "running",
    }))
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue(null))
    const createMsg = vi.fn().mockResolvedValue({})
    setModel("conversationMessage", "create", createMsg)
    const result = await startDiscussion("proj-1", "ws-1", { topic: "话题", participantAgentIds: ["a1"], startedBy: "user-1", startedByName: "张三" })
    expect(result.sessionId).toMatch(/^disc-/)
    expect(result.conversationId).toBe("conv-1")
    expect(createMsg).toHaveBeenCalledTimes(1) // 话题消息
  })
})

// ─── 熔断权限（闸#10） ─────────────────────────────────────────────────────

describe("abortDiscussion 权限", () => {
  beforeEach(() => vi.clearAllMocks())

  it("非群主、非发起人 → 403", async () => {
    setModel("projectDiscussionSession", "findFirst", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", startedBy: "user-owner", status: "running",
    }))
    const attempt = abortDiscussion("proj-1", "ws-1", "disc-1", { userId: "user-other", projectRole: "MEMBER" })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 403 })
  })

  it("发起人本人可熔断", async () => {
    setModel("projectDiscussionSession", "findFirst", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", startedBy: "user-starter", status: "running",
    }))
    setModel("projectDiscussionSession", "updateMany", vi.fn().mockResolvedValue({ count: 1 }))
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", workspaceId: "ws-1", projectId: "proj-1", roundCount: 2, tokenBudgetUsed: 100,
    }))
    const res = await abortDiscussion("proj-1", "ws-1", "disc-1", { userId: "user-starter", projectRole: "MEMBER" })
    expect(res.ok).toBe(true)
  })

  it("项目群主可熔断他人发起的讨论", async () => {
    setModel("projectDiscussionSession", "findFirst", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", startedBy: "user-starter", status: "running",
    }))
    setModel("projectDiscussionSession", "updateMany", vi.fn().mockResolvedValue({ count: 1 }))
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", workspaceId: "ws-1", projectId: "proj-1", roundCount: 1, tokenBudgetUsed: 0,
    }))
    const res = await abortDiscussion("proj-1", "ws-1", "disc-1", { userId: "user-owner", projectRole: "OWNER" })
    expect(res.ok).toBe(true)
  })
})

// ─── cron 超时巡检（闸#8） ─────────────────────────────────────────────────

describe("sweepTimeoutDiscussions（闸#8 第二道保险）", () => {
  beforeEach(() => vi.clearAllMocks())

  it("仅关闭超时的 running 会话", async () => {
    const overdue = [{ id: "row-1", sessionId: "disc-1", workspaceId: "ws-1" }]
    setModel("projectDiscussionSession", "findMany", vi.fn().mockResolvedValue(overdue))
    const updateMany = vi.fn().mockResolvedValue({ count: 1 })
    setModel("projectDiscussionSession", "updateMany", updateMany)
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue({
      id: "row-1", sessionId: "disc-1", workspaceId: "ws-1", projectId: "proj-1", roundCount: 1, tokenBudgetUsed: 0,
    }))
    const res = await sweepTimeoutDiscussions()
    expect(res.swept).toBe(1)
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "row-1", status: "running" } }))
  })
})

// ─── 轮次议程与质疑者（2026-10-15 调研 MAD 对抗机制引入） ─────────────────────

describe("roundAgenda 轮次议程 [长期红线]", () => {
  it("第 1 轮=立场陈述，第 2 轮=交叉回应，第 3 轮=方案融合，后续=查漏补缺", () => {
    expect(roundAgenda(1, 6)).toContain("立场陈述")
    expect(roundAgenda(2, 6)).toContain("交叉回应")
    expect(roundAgenda(3, 6)).toContain("方案融合")
    expect(roundAgenda(4, 6)).toContain("查漏补缺")
    expect(roundAgenda(6, 6)).toContain("6/6")
  })
})

describe("质疑者（魔鬼代言人）校验 [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("质疑者不是参与者 → 400", async () => {
    const attempt = startDiscussion("proj-1", "ws-1", {
      topic: "话题",
      participantAgentIds: ["a1"],
      devilAdvocateAgentId: "agent-not-invited",
      startedBy: "u",
    })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("合法质疑者 → 随会话落库", async () => {
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([{ agentId: "a1" }, { agentId: "a2" }]))
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))
    const createSession = vi.fn().mockResolvedValue({ id: "row-1", sessionId: "disc-1", maxRounds: MAX_DISCUSSION_ROUNDS, status: "running" })
    setModel("projectDiscussionSession", "create", createSession)
    setModel("projectDiscussionSession", "findUnique", vi.fn().mockResolvedValue(null))
    setModel("conversationMessage", "create", vi.fn().mockResolvedValue({}))

    await startDiscussion("proj-1", "ws-1", {
      topic: "话题",
      participantAgentIds: ["a1", "a2"],
      devilAdvocateAgentId: "a2",
      startedBy: "u",
    })
    const createArg = createSession.mock.calls[0][0]
    expect(createArg.data.devilAdvocateAgentId).toBe("a2")
  })
})


// ─── 蜂群协作辅助（ruflo 机制移植） ──────────────────────────────────────────

describe("parseQueenBrief（Queen 预备简报解析）", () => {
  const agents = [{ id: "a1", name: "Quincy" }, { id: "a2", name: "Sophia" }]
  it("按【名字】分段解析并匹配到参与者 id", () => {
    const raw = "【Quincy】负责报价结构与阶梯档位设计。\n【Sophia】负责客户沟通与交期承诺评估。"
    const focus = parseQueenBrief(raw, agents)
    expect(focus["a1"]).toContain("报价结构")
    expect(focus["a2"]).toContain("交期")
  })
  it("未知名字段落丢弃，不产生脏键", () => {
    const raw = "【路人】无关内容"
    expect(parseQueenBrief(raw, agents)).toEqual({})
  })
  it("空输入 → 空对象", () => {
    expect(parseQueenBrief("", agents)).toEqual({})
  })
})

describe("parseVote（共识投票解析）", () => {
  it("提取 JSON 对象并夹取 0-100", () => {
    const r = parseVote('前言 {"agreement": 150, "points": "交期激进"} 后记')
    expect(r.agreement).toBe(100)
    expect(r.points).toBe("交期激进")
  })
  it("非 JSON 输出降级为原文截断", () => {
    const r = parseVote("我基本同意这个方案")
    expect(r.agreement).toBeNull()
    expect(r.points).toContain("同意")
  })
})

describe("formatVoteSection（共识度聚合）", () => {
  it("低共识触发「需群主裁决」标记", () => {
    const s = formatVoteSection([
      { agentId: "a1", agentName: "Quincy", agreement: 40, points: "交期太紧" },
      { agentId: "a2", agentName: "Sophia", agreement: 50, points: "无" },
    ])
    expect(s).toContain("平均认同度 45%")
    expect(s).toContain("需群主裁决")
    expect(s).toContain("交期太紧")
  })
  it("高共识无告警", () => {
    const s = formatVoteSection([
      { agentId: "a1", agentName: "Quincy", agreement: 90, points: "无" },
      { agentId: "a2", agentName: "Sophia", agreement: 80, points: "无" },
    ])
    expect(s).toContain("平均认同度 85%")
    expect(s).not.toContain("需群主裁决")
  })
})

describe("persistConclusionMemory（supersedes 作废式沉淀）", () => {
  beforeEach(() => vi.clearAllMocks())
  it("写入前先把旧讨论报告归档", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 })
    const create = vi.fn().mockResolvedValue({})
    setModel("memory", "updateMany", updateMany)
    setModel("memory", "create", create)
    await persistConclusionMemory("ws-1", "proj-1", "话题", "【讨论报告】全文", "disc-1")
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ source: "project-discussion", status: "active" }),
      data: { status: "archived" },
    }))
    const arg = create.mock.calls[0][0]
    expect(arg.data.source).toBe("project-discussion")
    expect(arg.data.status).toBe("active")
    expect(arg.data.projectId).toBe("proj-1")
  })
})

describe("updateMemberDiscussionStats（贡献 EMA）", () => {
  beforeEach(() => vi.clearAllMocks())
  it("首次评分直接取均值，二次按 0.7/0.3 EMA 混合", async () => {
    const findUnique = vi.fn()
      .mockResolvedValueOnce({ id: "pm-1", discussionStats: null })
      .mockResolvedValueOnce({ id: "pm-1", discussionStats: JSON.stringify({ ema: 0.8, discussions: 1 }) })
    const update = vi.fn().mockResolvedValue({})
    setModel("projectMember", "findUnique", findUnique)
    setModel("projectMember", "update", update)
    const agents = [{ id: "a1" }]
    await updateMemberDiscussionStats("ws-1", "proj-1", agents, { a1: [0.9, 0.7] })
    expect(update).toHaveBeenCalledTimes(1)
    const first = JSON.parse(update.mock.calls[0][0].data.discussionStats)
    expect(first.ema).toBe(0.8)
    await updateMemberDiscussionStats("ws-1", "proj-1", agents, { a1: [0.5, 0.5] })
    const second = JSON.parse(update.mock.calls[1][0].data.discussionStats)
    expect(second.ema).toBeCloseTo(0.7 * 0.8 + 0.3 * 0.5, 5)
    expect(second.discussions).toBe(2)
  })
})

// ─── 状态查询 ──────────────────────────────────────────────────────────────

describe("getDiscussionState", () => {
  beforeEach(() => vi.clearAllMocks())

  it("无讨论 → session null", async () => {
    setModel("projectDiscussionSession", "findFirst", vi.fn().mockResolvedValue(null))
    const res = await getDiscussionState("proj-1", "ws-1")
    expect(res.session).toBeNull()
  })

  it("有讨论 → 返回会话与发言流", async () => {
    setModel("projectDiscussionSession", "findFirst", vi.fn().mockResolvedValue({
      sessionId: "disc-1", topic: "话题", status: "running", roundCount: 1, maxRounds: 6,
      participantAgentIds: "[\"a1\"]", conversationId: "conv-1", startedBy: "u", startedAt: new Date(), endReason: null,
    }))
    setModel("conversationMessage", "findMany", vi.fn().mockResolvedValue([
      { id: "m1", role: "assistant", content: "发言", senderUserId: null, senderAgentId: "a1", senderName: "智能体A", createdAt: new Date() },
    ]))
    const res = await getDiscussionState("proj-1", "ws-1")
    expect(res.session?.sessionId).toBe("disc-1")
    expect(res.messages).toHaveLength(1)
  })
})
