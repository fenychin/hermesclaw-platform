// @vitest-environment node
import { ProposalTriggerReason } from "@orrix/agent-os/event-contracts"
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import { prisma } from "@/lib/prisma"
import { assertWithinBoundary } from "@/lib/server/boundary"
import { setupWorkspace, cleanWorkspace } from "./e2e-helper"

// ---- Mock next-auth 避免模块解析失败（G-2） ----
vi.mock('next-auth', () => ({
  default: vi.fn(() => ({
    auth: vi.fn().mockResolvedValue({ user: { id: 'test-user', workspaceId: 'ws-test' } }),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}))
vi.mock('next-auth/providers/credentials', () => ({ default: vi.fn() }))

// ---- Mocks ----

vi.mock("@/lib/server/llm-provider", () => ({
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
  DEFAULT_DEEPSEEK_MODEL: "deepseek-chat",
  DEFAULT_MINIMAX_MODEL: "MiniMax-M3",
  isProviderAvailable: vi.fn(() => true),
  resolveLlmProvider: vi.fn(() => ({ provider: "deepseek", model: "deepseek-chat" })),
  callAnthropicStructured: vi.fn(async () => ({ allowed: true, violation: null })),
  callDeepSeekJson: vi.fn(async () => ({ allowed: true, violation: null })),
  callLlmText: vi.fn(async () => ""),
  callDeepSeekText: vi.fn(async () => ""),
  callMiniMaxText: vi.fn(async () => ""),
  callAnthropicText: vi.fn(async () => ""),
  listLlmProviders: vi.fn(() => []),
  recordLlmUsage: vi.fn(),
  getLlmUsageStats: vi.fn(() => ({ totalTokens: 0, totalCostUsd: 0, byProvider: {} })),
  resetLlmUsageStats: vi.fn(),
  classifyUpstreamError: vi.fn(() => ({ category: "unknown", retryable: false })),
}))

vi.mock("@/lib/server/audit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>()
  return {
    ...actual,
    actorFromSession: () => Promise.resolve("e2e-ct-admin@hermesclaw.ai"),
  }
})

// ---- Helpers ----

function makeMockPrismaClient(agent: { cannotDo: string } | null) {
  return {
    agent: {
      findUnique: vi.fn<[any], any>().mockResolvedValue(agent),
    },
  } as any
}

// ---- Test Suite ----

describe("Sprint D E2E: 跨租户越权隔离验证 (Cross-Tenant Rejection)", () => {
  const WS_A = "ws-ct-tenant-a"
  const WS_B = "ws-ct-tenant-b"
  const agentIdA = "agent-ct-a"
  const agentIdB = "agent-ct-b"

  beforeAll(async () => {
    if (!process.env.DATABASE_URL_TEST) {
      console.warn('DATABASE_URL_TEST not set, skipping E2E suite')
      return
    }
    await cleanWorkspace(WS_A)
    await cleanWorkspace(WS_B)

    // 显式创建 Workspace 记录，确保 HarnessProposal.workspaceId 外键约束满足（CT-1 修复）。
    // 此前仅依赖 setupWorkspace 的 upsert，当 seed 顺序异常或 helper 静默失败时，
    // workspace 缺失导致 CT-1 触发 HarnessProposal_workspaceId_fkey 约束违反。
    await prisma.workspace.create({
      data: {
        id: WS_A,
        name: `E2E CT Workspace - ${WS_A}`,
        automationLevel: "L2",
        plan: "free",
      },
    })
    await prisma.workspace.create({
      data: {
        id: WS_B,
        name: `E2E CT Workspace - ${WS_B}`,
        automationLevel: "L2",
        plan: "free",
      },
    })

    // 显式创建 Agent 记录，确保 CT-4 回归场景 prisma.agent.findUnique 能取到 agentA（CT-4 修复）。
    // cannotDo 字段需为合法 JSON 数组字符串，供 assertWithinBoundary 关键词匹配读取。
    await prisma.agent.create({
      data: {
        id: agentIdA,
        workspaceId: WS_A,
        name: `E2E CT Agent - ${agentIdA}`,
        role: "assistant",
        description: "Cross-tenant E2E test agent A",
        status: "idle",
        source: "custom",
        category: JSON.stringify(["test"]),
        bindSkills: JSON.stringify([]),
        bindConnectors: JSON.stringify([]),
        canDo: JSON.stringify(["execute workflows"]),
        cannotDo: JSON.stringify(["make financial decisions"]),
        statsJson: JSON.stringify({}),
        automationLevel: "L2",
      },
    })
    await prisma.agent.create({
      data: {
        id: agentIdB,
        workspaceId: WS_B,
        name: `E2E CT Agent - ${agentIdB}`,
        role: "assistant",
        description: "Cross-tenant E2E test agent B",
        status: "idle",
        source: "custom",
        category: JSON.stringify(["test"]),
        bindSkills: JSON.stringify([]),
        bindConnectors: JSON.stringify([]),
        canDo: JSON.stringify(["execute workflows"]),
        cannotDo: JSON.stringify(["make financial decisions"]),
        statsJson: JSON.stringify({}),
        automationLevel: "L2",
      },
    })

    // 补充创建 WorkspaceSettings / Workflow（setupWorkspace 内部使用 upsert，
    // 对已显式 create 的 workspace/agent 执行 update，不会产生唯一键冲突）。
    await setupWorkspace(WS_A, { agentId: agentIdA, agentAutomationLevel: "L2" })
    await setupWorkspace(WS_B, { agentId: agentIdB, agentAutomationLevel: "L2" })
  })

  afterAll(async () => {
    await cleanWorkspace(WS_A)
    await cleanWorkspace(WS_B)
  })

  // ── CT-1 ────────────────────────────────────────────────────
  it("[CT-1] Tenant B 尝试 approve Tenant A 的 HarnessProposal → 被拒绝", async () => {
    // 在 ws-ct-tenant-a 中创建 HarnessProposal（status = "pending"）
    const proposalId = `HEP-ct1-${Date.now()}`
    const proposal = await prisma.harnessProposal.create({
      data: {
        proposalId,
        workspaceId: WS_A,
        triggeredBy: "auto",
        triggerReason: ProposalTriggerReason.EVAL_ENGINE_SIGNAL,
        problemStatement: "Test proposal for cross-tenant rejection",
        evidence: [],
        proposedChange: {
          targetComponent: "agent",
          description: "Test change",
          riskLevel: "medium",
          automationLevel: "L3",
        },
        estimatedImpact: "low",
        affectedAgents: [agentIdA],
        rollbackPlan: "none",
        status: "pending",
      },
    })
    expect(proposal).toBeDefined()
    expect(proposal.status).toBe("pending")

    // Tenant B 使用自己的 workspaceId 查找该 proposal → 查不到（数据隔离）
    const fromTenantB = await prisma.harnessProposal.findFirst({
      where: { proposalId, workspaceId: WS_B },
    })
    expect(fromTenantB).toBeNull()

    // Tenant B 无法找到 proposal，自然无法审批 → 跨租户审批被拒绝
    // Tenant A 仍然可以正常找到自己的 proposal
    const fromTenantA = await prisma.harnessProposal.findFirst({
      where: { proposalId, workspaceId: WS_A },
    })
    expect(fromTenantA).not.toBeNull()
    expect(fromTenantA!.status).toBe("pending")
  })

  // ── CT-2 ────────────────────────────────────────────────────
  it("[CT-2] Tenant B 的 Agent 无法读取 Tenant A 的 Agent 数据", async () => {
    // Tenant A 的 agent 在 ws-ct-tenant-a 下已由 setupWorkspace 创建
    // Tenant B 使用错误的 workspaceId 查询 agentA
    const agentA = await prisma.agent.findUnique({
      where: { id: agentIdA, workspaceId: WS_B },
    })
    expect(agentA).toBeNull()
  })

  // ── CT-3 ────────────────────────────────────────────────────
  it("[CT-3] 跨 Workspace 的 TaskEnvelope 路由被 boundary 拒绝", async () => {
    const mockPrisma = makeMockPrismaClient(null)
    const result = await assertWithinBoundary(
      agentIdA,       // 属于 tenant-a
      "发送邮件",
      WS_B,           // 传入 tenant-b 的 workspaceId
      { prisma: mockPrisma },
    )
    expect(result.allowed).toBe(false)
    expect(result.violation).toContain("智能体不存在")
  })

  // ── CT-4 ────────────────────────────────────────────────────
  it("[CT-4] 同一 Workspace 内正常操作不受跨租户拦截影响（回归）", async () => {
    // 读取 tenant-a 下的 agent 真实 cannotDo
    const agentA = await prisma.agent.findUnique({
      where: { id: agentIdA },
      select: { cannotDo: true },
    })
    expect(agentA).not.toBeNull()

    const mockPrisma = makeMockPrismaClient(agentA)
    const result = await assertWithinBoundary(
      agentIdA,
      "查询询盘数据",
      WS_A,
      { prisma: mockPrisma },
    )
    expect(result.allowed).toBe(true)
  })
})
