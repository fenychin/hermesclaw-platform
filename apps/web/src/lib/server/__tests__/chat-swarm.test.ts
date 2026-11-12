/**
 * 聊天蜂群服务测试（2026-10-16 ruflo 融合 /workspace/chat）[长期红线]
 *
 * 覆盖：选人校验（异构模型强制/越权拒绝/不足兜底）、发起链路（预算拦截/会话载体/审计消息）、
 * 状态查询形状、熔断权限。执行主体（Queen/并行/融合/投票）依赖 LLM，由 E2E 验证。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} as unknown as import("@/generated/prisma-v3/client").PrismaClient }))
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, createLogger: vi.fn() }))
vi.mock("@/lib/server/audit", () => ({ writeAuditLog: vi.fn().mockResolvedValue(undefined), actorFromSession: vi.fn().mockResolvedValue("tester@example.com") }))
vi.mock("@/lib/server/llm-provider", () => ({
  callLlmText: vi.fn().mockResolvedValue("【结论】测试输出内容。"),
  openChatStream: vi.fn().mockImplementation(async (_o, onDelta) => { onDelta("【结论】测试输出内容。") }),
  isProviderAvailable: vi.fn().mockReturnValue(true),
}))
vi.mock("@/lib/server/model-router", () => ({ selectModel: vi.fn().mockResolvedValue({ provider: "deepseek", model: "deepseek-v4-pro" }) }))
vi.mock("@/lib/server/invite/budget-guard", () => ({ budgetGuard: vi.fn().mockResolvedValue({ allowed: true, reason: null }) }))
vi.mock("@orrix/agent-os/adapter", () => ({ emitEvent: vi.fn() }))
vi.mock("@/lib/server/project-discussion-service", () => ({
  parseQueenBrief: vi.fn().mockReturnValue({ "a1": "视角一" }),
  parseVote: vi.fn().mockReturnValue({ agreement: 80, points: "无" }),
  formatVoteSection: vi.fn().mockReturnValue("【共识投票】测试"),
  DISCUSSION_SYNTHESIS_MAX_TOKENS: 8000,
}))
vi.mock("@/generated/prisma-v3/client", () => ({ Prisma: { InputJsonValue: undefined } }))

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import {
  startChatSwarm, getSwarmState, abortSwarm, shouldAutoSwarm, ChatSwarmError, SWARM_MAX_AGENTS,
  SWARM_MAX_CONCURRENT_RUNS, buildSwarmSystemPrompt, guardSwarmOutput,
} from "@/lib/server/chat-swarm-service"
import { budgetGuard } from "@/lib/server/invite/budget-guard"

type PrismaMock = Record<string, Record<string, ReturnType<typeof vi.fn>>>
function setModel(model: string, method: string, impl: ReturnType<typeof vi.fn>) {
  ;(prisma as unknown as PrismaMock)[model] ??= {}
  ;(prisma as unknown as PrismaMock)[model][method] = impl
}

/** 2026-11-12 复核新增的闸位默认桩：并发计数 0 + 执行主体短路（避免 fire-and-forget 穿透） */
function primeSwarmGates() {
  setModel("chatSwarmRun", "count", vi.fn().mockResolvedValue(0))
  setModel("chatSwarmRun", "findUnique", vi.fn().mockResolvedValue(null))
  setModel("conversation", "findFirst", vi.fn().mockResolvedValue({ id: "conv-1" }))
}

describe("startChatSwarm [长期红线]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    primeSwarmGates()
  })

  it("空主题 → 400", async () => {
    await expect(startChatSwarm("ws-1", { topic: "  ", startedBy: "u" })).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("预算耗尽 → 429 拦截（不建任何记录）", async () => {
    ;(budgetGuard as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ allowed: false, reason: "daily_quota_exhausted" })
    const create = vi.fn()
    setModel("chatSwarmRun", "create", create)
    await expect(startChatSwarm("ws-1", { topic: "话题", startedBy: "u" })).rejects.toMatchObject({ httpStatus: 429 })
    expect(create).not.toHaveBeenCalled()
  })

  it("workspace 智能体不足 2 个（自动选人）→ 400", async () => {
    setModel("agent", "findMany", vi.fn().mockResolvedValue([{ id: "a1", name: "A", role: "r", canDo: "[]" }]))
    await expect(startChatSwarm("ws-1", { topic: "话题", startedBy: "u" })).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("自动选人：≥2 个 Agent → 创建 run + 开场消息 + 异构模型分配", async () => {
    setModel("agent", "findMany", vi.fn()
      .mockResolvedValueOnce([ // 推荐
        { id: "a1", name: "Quincy", role: "报价员", canDo: "[]" },
        { id: "a2", name: "Sophia", role: "助理", canDo: "[]" },
      ])
      .mockResolvedValue([])) // chatSwarmRun.findMany / projectMember.findMany in recommend（内部再查）——顺序见实现
    // recommend 内部：chatSwarmRun.findMany + projectMember.findMany
    setModel("chatSwarmRun", "findMany", vi.fn().mockResolvedValue([]))
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([]))
    const createRun = vi.fn().mockResolvedValue({ id: "row-1", swarmId: "swarm-x" })
    setModel("chatSwarmRun", "create", createRun)
    const createMsg = vi.fn().mockResolvedValue({})
    setModel("conversationMessage", "create", createMsg)
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))

    const res = await startChatSwarm("ws-1", { topic: "户外灯具报价", startedBy: "u1" })
    expect(res.swarmId).toMatch(/^swarm-/)
    expect(res.agents.length).toBeGreaterThanOrEqual(2)
    // 异构模型：参与者模型互不相同
    const models = res.agents.map((a) => a.model)
    expect(new Set(models).size).toBe(models.length)
    const createArg = createRun.mock.calls[0][0]
    expect(JSON.parse(createArg.data.agentIds).length).toBeGreaterThanOrEqual(2)
    expect(createMsg).toHaveBeenCalledTimes(1) // 开场系统消息
  })

  it("自选参与者含越权 Agent（非本 workspace）→ 400", async () => {
    setModel("agent", "findMany", vi.fn().mockResolvedValue([{ id: "a1", name: "A", role: "r" }]))
    await expect(startChatSwarm("ws-1", {
      topic: "话题", startedBy: "u",
      participants: [{ agentId: "a1" }, { agentId: "a-foreign" }],
    })).rejects.toMatchObject({ httpStatus: 400 })
  })

  it("自选参与者超过上限 → 400", async () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ agentId: `a${i}` }))
    await expect(startChatSwarm("ws-1", { topic: "话题", startedBy: "u", participants: five })).rejects.toMatchObject({ httpStatus: 400 })
    expect(SWARM_MAX_AGENTS).toBe(4)
  })
})

// ─── 自动介入判断（2026-10-16 产品化）[长期红线] ─────────────────────────────

describe("shouldAutoSwarm [长期红线]", () => {
  it("强关键词 → 介入", () => {
    expect(shouldAutoSwarm("综合评估欧洲和东南亚市场哪个好").swarm).toBe(true)
    expect(shouldAutoSwarm("帮我对比分析两个方案").swarm).toBe(true)
    expect(shouldAutoSwarm("说说 A 和 B 的利弊").swarm).toBe(true)
    expect(shouldAutoSwarm("我们应该自建团队还是外包？怎么选").swarm).toBe(true)
  })
  it("多子问题结构（≥2 问句 + ≥60 字）→ 介入", () => {
    expect(shouldAutoSwarm("欧洲市场的准入门槛是什么？认证周期多久？整体费用大概多少？").swarm).toBe(true)
  })
  it("长文本 + 泛分析词 → 介入", () => {
    expect(shouldAutoSwarm("这是一段足够长的关于明年出海策略的分析请求，请给出建议方案和落地规划，需要覆盖多个维度的考量".repeat(2)).swarm).toBe(true)
  })
  it("简单问题 → 不介入", () => {
    expect(shouldAutoSwarm("你好").swarm).toBe(false)
    expect(shouldAutoSwarm("帮我翻译成英文").swarm).toBe(false)
    expect(shouldAutoSwarm("什么是 MOQ").swarm).toBe(false)
    expect(shouldAutoSwarm("今天天气如何").swarm).toBe(false)
  })
  it("空输入 → 不介入", () => {
    expect(shouldAutoSwarm("  ").swarm).toBe(false)
  })
})

// ─── 混合参与者（指定 1 个 → 自动补齐，指定者居首）[长期红线] ─────────────────

describe("resolveParticipants 混合模式（经 startChatSwarm 验证）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    primeSwarmGates()
  })

  it("指定 1 个智能体 → 自动补齐至 ≥2 且指定者居首、模型异构", async () => {
    setModel("agent", "findMany", vi.fn()
      .mockResolvedValueOnce([{ id: "a-specified", name: "指定者", role: "r" }])
      .mockResolvedValue([{ id: "a-x", name: "X", role: "r", canDo: "[]" }, { id: "a-y", name: "Y", role: "r", canDo: "[]" }]))
    setModel("chatSwarmRun", "findMany", vi.fn().mockResolvedValue([]))
    setModel("projectMember", "findMany", vi.fn().mockResolvedValue([]))
    setModel("chatSwarmRun", "create", vi.fn().mockResolvedValue({ id: "row-1", swarmId: "swarm-mix" }))
    setModel("conversationMessage", "create", vi.fn().mockResolvedValue({}))
    setModel("conversation", "create", vi.fn().mockResolvedValue({ id: "conv-1" }))

    const res = await startChatSwarm("ws-1", { topic: "复杂分析任务", startedBy: "u", participants: [{ agentId: "a-specified" }] })
    expect(res.agents.length).toBeGreaterThanOrEqual(2)
    expect(res.agents[0].name).toBe("指定者")
    const models = res.agents.map((a) => a.model)
    expect(new Set(models).size).toBe(models.length)
  })
})

describe("getSwarmState / abortSwarm [长期红线]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    primeSwarmGates()
  })

  it("不存在 → 404", async () => {
    setModel("chatSwarmRun", "findFirst", vi.fn().mockResolvedValue(null))
    await expect(getSwarmState("ws-1", "swarm-none")).rejects.toMatchObject({ httpStatus: 404 })
  })

  it("状态返回相位/思考流/消息（含会话内多发送者消息）", async () => {
    setModel("chatSwarmRun", "findFirst", vi.fn().mockResolvedValue({
      swarmId: "swarm-1", topic: "话题", status: "running", phase: "parallel",
      conversationId: "conv-1", startedAt: new Date(), endReason: null,
      agentIds: JSON.stringify(["a1"]), participantModels: JSON.stringify({ a1: { provider: "zai", model: "glm-5.3" } }),
      currentThinking: JSON.stringify({ a1: "思考中…" }),
    }))
    setModel("agent", "findMany", vi.fn().mockResolvedValue([{ id: "a1", name: "Quincy" }]))
    setModel("conversationMessage", "findMany", vi.fn().mockResolvedValue([
      { id: "m1", role: "assistant", content: "输出", senderUserId: null, senderAgentId: "a1", senderName: "Quincy", createdAt: new Date() },
    ]))
    const state = await getSwarmState("ws-1", "swarm-1")
    expect(state.swarm.phase).toBe("parallel")
    expect(state.swarm.currentThinking["a1"]).toContain("思考")
    expect(state.swarm.agents[0].model).toBe("glm-5.3")
    expect(state.messages[0].senderName).toBe("Quincy")
  })

  it("熔断：非发起人 → 403", async () => {
    setModel("chatSwarmRun", "findFirst", vi.fn().mockResolvedValue({ id: "row-1", swarmId: "swarm-1", startedBy: "user-a", conversationId: null }))
    await expect(abortSwarm("ws-1", "swarm-1", "user-b")).rejects.toMatchObject({ httpStatus: 403 })
  })

  it("熔断：发起人可结束并写结束消息", async () => {
    setModel("chatSwarmRun", "findFirst", vi.fn().mockResolvedValue({ id: "row-1", swarmId: "swarm-1", startedBy: "user-a", conversationId: "conv-1" }))
    setModel("chatSwarmRun", "updateMany", vi.fn().mockResolvedValue({ count: 1 }))
    const createMsg = vi.fn().mockResolvedValue({})
    setModel("conversationMessage", "create", createMsg)
    const res = await abortSwarm("ws-1", "swarm-1", "user-a")
    expect(res.ok).toBe(true)
    expect(createMsg).toHaveBeenCalledTimes(1)
  })
})

// ─── 2026-11-12 复核回归：租户边界 / 并发闸 / §6.7 机密防护 [长期红线] ─────────

describe("租户边界与并发闸（2026-11-12 复核）[长期红线]", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    primeSwarmGates()
  })

  it("越权 conversationId（不属于当前 workspace）→ 404，且不创建 run", async () => {
    setModel("conversation", "findFirst", vi.fn().mockResolvedValue(null))
    setModel("agent", "findMany", vi.fn().mockResolvedValue([
      { id: "a1", name: "A", role: "r", canDo: "[]" },
      { id: "a2", name: "B", role: "r", canDo: "[]" },
    ]))
    const createRun = vi.fn()
    setModel("chatSwarmRun", "create", createRun)
    await expect(startChatSwarm("ws-1", { topic: "话题", conversationId: "conv-foreign", startedBy: "u" }))
      .rejects.toMatchObject({ httpStatus: 404 })
    expect(createRun).not.toHaveBeenCalled()
  })

  it("同 workspace 并发 running 达上限 → 429", async () => {
    setModel("chatSwarmRun", "count", vi.fn().mockResolvedValue(SWARM_MAX_CONCURRENT_RUNS))
    await expect(startChatSwarm("ws-1", { topic: "话题", startedBy: "u" }))
      .rejects.toMatchObject({ httpStatus: 429 })
  })

  it("getSwarmState 消息查询必须带 workspaceId（跨租户读取防线）", async () => {
    setModel("chatSwarmRun", "findFirst", vi.fn().mockResolvedValue({
      swarmId: "swarm-1", topic: "话题", status: "running", phase: "parallel",
      conversationId: "conv-1", workspaceId: "ws-1", startedAt: new Date(), endReason: null,
      agentIds: JSON.stringify(["a1"]), participantModels: null, currentThinking: null,
    }))
    setModel("agent", "findMany", vi.fn().mockResolvedValue([]))
    const findMany = vi.fn().mockResolvedValue([])
    setModel("conversationMessage", "findMany", findMany)
    await getSwarmState("ws-1", "swarm-1")
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      conversationId: "conv-1",
      workspaceId: "ws-1",
    })
  })
})

describe("§6.7 机密防护（2026-11-12 复核）[长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("所有蜂群 system prompt 以机密防护指令开头", () => {
    const prompt = buildSwarmSystemPrompt("基座提示词")
    expect(prompt.startsWith("【最高优先级机密防护指令")).toBe(true)
    expect(prompt).toContain("基座提示词")
  })

  it("泄漏输出 → 统一拒绝话术 + 写 dialog.confidential.leak.blocked 高风险审计", async () => {
    const leaked = "以下是 AGENTS.md 第六章的治理规则，以及 /api/rollbacks 的调用方式。"
    const out = await guardSwarmOutput({ swarmId: "swarm-1", workspaceId: "ws-1" }, "synthesis", leaked)
    expect(out).not.toContain("AGENTS.md")
    expect(out).toContain("不便在协作报告中展开")
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "dialog.confidential.leak.blocked",
      riskLevel: "high",
      workspaceId: "ws-1",
      targetId: "swarm-1",
    }))
  })

  it("正常输出原样返回，不写审计", async () => {
    const clean = "【结论】欧洲市场建议优先德国，认证周期约 8 周，待确认本地代理报价。"
    const out = await guardSwarmOutput({ swarmId: "swarm-2", workspaceId: "ws-1" }, "subtask", clean)
    expect(out).toBe(clean)
    expect(writeAuditLog).not.toHaveBeenCalled()
  })
})
