// @vitest-environment node
/**
 * Chat 认知会话 + 记忆 e2e 测试（C1-C4 验收 — v3.44.09-dev）
 *
 * 验收目标：
 *   C1. /api/chat 入口创建/绑定 HermesCognitiveSession —— Chat 不再是无状态
 *   C2. 推理前执行 MemoryPolicy.topK 检索，注入 systemPrompt —— Chat 有记忆
 *   C3. 推理后执行记忆写入（Memory 表 + MemoryRevision）—— 记忆持续积累
 *   C4. 与 §3.6 WorkflowSession 完整绑定
 *
 * 测试策略：
 *   - 直接调用 chat-cognitive-service + chat-memory-service（不调 /api/chat 全链路，避免 LLM 调用）
 *   - DB 真实连接，验证 HermesCognitiveSession + WorkflowSession + Memory + MemoryRevision 持久化
 *   - Mock MemoryPolicyService.getPolicyWithRevisions 返回固定 topK
 *
 * 三域归属：Hermes 控制域（认知会话 + 记忆属 Hermes 治理核心）。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { bindCognitiveSession, completeCognitiveSession } from "@/lib/server/chat-cognitive-service"
import { retrieveMemoryContext, writeChatMemory, backfillMemoryRefs } from "@/lib/server/chat-memory-service"

// ==============================
// Mock MemoryPolicyService（避免依赖 workspace.memoryPolicy JSON）
// ==============================
vi.mock("@/lib/server/memory-policy-service", () => ({
  MemoryPolicyService: {
    getPolicyWithRevisions: vi.fn().mockResolvedValue({
      policy: {
        policyId: "mp-test",
        shortTermTtl: 3600,
        midTermTtl: 86400,
        longTermRetention: "forever",
        retrievalStrategy: "hybrid",
        topK: 10,
        version: "1.0.0",
      },
      revisions: [],
    }),
  },
  TOPK_APPROVAL_THRESHOLD: 30,
  TOPK_MIN: 1,
  TOPK_MAX: 50,
}))

// ==============================
// 测试常量
// ==============================
const TEST_USER_ID = "user-e2e-123"
const TEST_WORKSPACE = `ws-chat-cog-${Date.now()}`

// ==============================
// beforeAll / afterAll
// ==============================
beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[chat-cognitive] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `chat-cog-${TEST_USER_ID}@hermesclaw.test`,
      name: "Chat Cog E2E User",
      role: "admin",
    },
  })

  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "Chat Cog E2E WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: TEST_WORKSPACE,
        userId: TEST_USER_ID,
      },
    },
    update: { role: "ADMIN" },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: TEST_USER_ID,
      role: "ADMIN",
    },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  // 清理（按依赖顺序）
  await prisma.memoryRevision.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.memory.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.memoryAccessLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.workflowSession.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.hermesCognitiveSession.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.executionEvent.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.workspace.deleteMany({ where: { id: TEST_WORKSPACE } }).catch(() => {})
})

// ============================================================
// C1+C4: bindCognitiveSession — 创建 HermesCognitiveSession + WorkflowSession
// ============================================================
describe("C1+C4 — bindCognitiveSession", () => {
  it("应创建 HermesCognitiveSession + WorkflowSession 并相互绑定", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const taskId = `chat-task-${Date.now()}`
    const workflowRunId = `chat-wf-${Date.now()}`

    const result = await bindCognitiveSession({
      workspaceId: TEST_WORKSPACE,
      taskId,
      workflowRunId,
      industryId: "default",
      actor: TEST_USER_ID,
      userMessageExcerpt: "帮我分析一下销售数据",
    })

    expect(result.created).toBe(true)
    expect(result.cognitiveSessionId).toMatch(/^cog-/)
    expect(result.workflowSessionId).toMatch(/^wfs-/)

    // 验证 HermesCognitiveSession 在 DB 中
    const cogSession = await prisma.hermesCognitiveSession.findUnique({
      where: { cognitiveSessionId: result.cognitiveSessionId },
    })
    expect(cogSession).not.toBeNull()
    expect(cogSession?.status).toBe("active")
    expect(cogSession?.goal).toContain("销售数据")
    expect(cogSession?.workspaceId).toBe(TEST_WORKSPACE)

    // 验证 WorkflowSession 在 DB 中并绑定 cognitiveSessionId
    const wfSession = await prisma.workflowSession.findUnique({
      where: { workflowRunId },
    })
    expect(wfSession).not.toBeNull()
    expect(wfSession?.cognitiveSessionId).toBe(result.cognitiveSessionId)
    expect(wfSession?.taskId).toBe(taskId)
    expect(wfSession?.status).toBe("running")
  })

  it("幂等：同 workflowRunId 重复调用返回已有 session", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const taskId = `chat-task-idem-${Date.now()}`
    const workflowRunId = `chat-wf-idem-${Date.now()}`

    const first = await bindCognitiveSession({
      workspaceId: TEST_WORKSPACE,
      taskId,
      workflowRunId,
      actor: TEST_USER_ID,
      userMessageExcerpt: "第一次调用",
    })

    const second = await bindCognitiveSession({
      workspaceId: TEST_WORKSPACE,
      taskId,
      workflowRunId,
      actor: TEST_USER_ID,
      userMessageExcerpt: "第二次调用（应幂等返回）",
    })

    expect(second.created).toBe(false)
    expect(second.cognitiveSessionId).toBe(first.cognitiveSessionId)
    expect(second.workflowSessionId).toBe(first.workflowSessionId)
  })
})

// ============================================================
// C1 收尾: completeCognitiveSession — 标记认知会话完成
// ============================================================
describe("C1 收尾 — completeCognitiveSession", () => {
  it("应将 HermesCognitiveSession + WorkflowSession 标记为 completed", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const taskId = `chat-task-comp-${Date.now()}`
    const workflowRunId = `chat-wf-comp-${Date.now()}`

    const { cognitiveSessionId } = await bindCognitiveSession({
      workspaceId: TEST_WORKSPACE,
      taskId,
      workflowRunId,
      actor: TEST_USER_ID,
      userMessageExcerpt: "测试完成标记",
    })

    await completeCognitiveSession(
      cognitiveSessionId,
      workflowRunId,
      TEST_WORKSPACE,
      "这是 LLM 的响应内容",
    )

    const cogSession = await prisma.hermesCognitiveSession.findUnique({
      where: { cognitiveSessionId },
    })
    expect(cogSession?.status).toBe("completed")
    expect(cogSession?.endedAt).toBeInstanceOf(Date)

    const wfSession = await prisma.workflowSession.findUnique({
      where: { workflowRunId },
    })
    expect(wfSession?.status).toBe("completed")
    expect(wfSession?.completedAt).toBeInstanceOf(Date)
  })
})

// ============================================================
// C2: retrieveMemoryContext — 推理前检索记忆
// ============================================================
describe("C2 — retrieveMemoryContext", () => {
  it("应返回空 memoryContextBlock（无历史记忆时）", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const result = await retrieveMemoryContext({
      workspaceId: TEST_WORKSPACE,
      userMessage: "这是一条全新的消息，没有任何历史记忆",
      taskId: `task-c2-empty-${Date.now()}`,
    })

    expect(result.hitCount).toBe(0)
    expect(result.memoryContextBlock).toBe("")
    expect(result.topK).toBe(10) // 来自 mock
    expect(result.retrievalStrategy).toBe("hybrid")
    expect(result.memoryRefs).toEqual([])
  })

  it("应检索到匹配的历史记忆并返回 memoryContextBlock", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 先写入一条记忆
    await prisma.memory.create({
      data: {
        id: `mem-c2-${Date.now()}`,
        workspaceId: TEST_WORKSPACE,
        type: "mid",
        content: "用户偏好使用 TypeScript 开发",
        summary: "用户偏好 TypeScript",
        source: "chat",
        tags: "[]",
        status: "active",
        version: 1,
      },
    })

    const result = await retrieveMemoryContext({
      workspaceId: TEST_WORKSPACE,
      userMessage: "TypeScript",
      taskId: `task-c2-hit-${Date.now()}`,
    })

    expect(result.hitCount).toBeGreaterThan(0)
    expect(result.memoryContextBlock).toContain("相关记忆上下文")
    expect(result.memoryContextBlock).toContain("TypeScript")
    expect(result.memoryRefs.length).toBeGreaterThan(0)
  })
})

// ============================================================
// C3: writeChatMemory — 推理后写入记忆
// ============================================================
describe("C3 — writeChatMemory", () => {
  it("应写入 Memory 表 + MemoryRevision 初始快照", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const taskId = `task-c3-${Date.now()}`
    const userMessage = "帮我写一个 React 组件"
    const assistantResponse = "这是一个简单的 React 组件代码..."

    await writeChatMemory({
      workspaceId: TEST_WORKSPACE,
      userMessage,
      assistantResponse,
      taskId,
      cognitiveSessionId: `cog-c3-${Date.now()}`,
      actor: TEST_USER_ID,
    })

    // 验证 Memory 表有记录
    const memories = await prisma.memory.findMany({
      where: {
        workspaceId: TEST_WORKSPACE,
        source: "chat",
        content: { contains: "React 组件" },
      },
      orderBy: { createdAt: "desc" },
      take: 1,
    })

    expect(memories.length).toBeGreaterThan(0)
    const mem = memories[0]
    expect(mem.type).toBe("short")
    expect(mem.source).toBe("chat")
    expect(mem.content).toContain("用户: 帮我写一个 React 组件")
    expect(mem.content).toContain("助手: 这是一个简单的 React 组件代码")
    expect(mem.summary).toContain("React 组件")

    // 验证 MemoryRevision 初始快照存在
    const revisions = await prisma.memoryRevision.findMany({
      where: { memoryId: mem.id },
    })
    expect(revisions.length).toBeGreaterThanOrEqual(1)
    expect(revisions[0].version).toBe(1)
  })
})

// ============================================================
// C2+C3 端到端：写入记忆 → 检索记忆
// ============================================================
describe("C2+C3 端到端 — 写入 → 检索", () => {
  it("完整记忆循环：写入对话 → 下次对话检索到", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const uniqueKeyword = `unique-cog-keyword-${Date.now()}`

    // Step 1: 写入记忆（模拟第一次对话）
    await writeChatMemory({
      workspaceId: TEST_WORKSPACE,
      userMessage: `请记住这个关键词: ${uniqueKeyword}`,
      assistantResponse: `好的，我已记住关键词 ${uniqueKeyword}`,
      taskId: `task-e2e-write-${Date.now()}`,
      cognitiveSessionId: `cog-e2e-${Date.now()}`,
      actor: TEST_USER_ID,
    })

    // Step 2: 检索记忆（模拟第二次对话，用相同关键词）
    const result = await retrieveMemoryContext({
      workspaceId: TEST_WORKSPACE,
      userMessage: uniqueKeyword,
      taskId: `task-e2e-read-${Date.now()}`,
    })

    expect(result.hitCount).toBeGreaterThan(0)
    expect(result.memoryContextBlock).toContain(uniqueKeyword)
    expect(result.memoryRefs.length).toBeGreaterThan(0)

    // Step 3: 回填 memoryRefs 到 HermesCognitiveSession
    const cogSessionId = `cog-backfill-${Date.now()}`
    await prisma.hermesCognitiveSession.create({
      data: {
        cognitiveSessionId: cogSessionId,
        workspaceId: TEST_WORKSPACE,
        mode: "human-in-loop",
        goal: "测试 memoryRefs 回填",
        inputContext: {},
        status: "active",
        startedAt: new Date(),
        createdBy: TEST_USER_ID,
      },
    })

    await backfillMemoryRefs(cogSessionId, result.memoryRefs)

    const updated = await prisma.hermesCognitiveSession.findUnique({
      where: { cognitiveSessionId: cogSessionId },
    })
    expect(updated?.memoryRefs).toEqual(result.memoryRefs)
  })
})

// ============================================================
// C4: WorkflowSession 绑定验证
// ============================================================
describe("C4 — WorkflowSession 与 HermesCognitiveSession 绑定", () => {
  it("WorkflowSession.cognitiveSessionId 应指向 HermesCognitiveSession", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const taskId = `task-c4-${Date.now()}`
    const workflowRunId = `chat-wf-c4-${Date.now()}`

    const result = await bindCognitiveSession({
      workspaceId: TEST_WORKSPACE,
      taskId,
      workflowRunId,
      actor: TEST_USER_ID,
      userMessageExcerpt: "C4 绑定验证",
    })

    // 验证 WorkflowSession.cognitiveSessionId 指向 HermesCognitiveSession
    const wfSession = await prisma.workflowSession.findUnique({
      where: { workflowRunId },
      include: { cognitiveSession: true },
    })

    expect(wfSession?.cognitiveSession).not.toBeNull()
    expect(wfSession?.cognitiveSession?.cognitiveSessionId).toBe(result.cognitiveSessionId)
    expect(wfSession?.cognitiveSession?.workspaceId).toBe(TEST_WORKSPACE)
    expect(wfSession?.cognitiveSession?.status).toBe("active")
  })
})
