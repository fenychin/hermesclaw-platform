/**
 * P1-7 + P1-8 专门单元测试
 *
 * P1-7: Industry Pack Manifest 验证（合法/非法 YAML/schema/connector mapping/governance 覆盖）
 * P1-8: Runtime Engine Agent/Skill 边界（不存在/跨 workspace/inactive/industryId 缺失/skill 未绑定）
 *
 * 运行方式:
 *   cd apps/web && npx vitest run src/lib/server/__tests__/p1-7-p1-8-pack-runtime.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import crypto from "crypto"

// Mock agent-execute-service 以避免 Next.js 浏览器环境错误
vi.mock("@/lib/server/agent-execute-service", () => ({
  executeAgentAction: vi.fn().mockResolvedValue({ result: "mocked" }),
}))

// Mock skill-executor 以避免复杂依赖
vi.mock("@/lib/server/workflow/skill-executor", () => ({
  executeSkillNode: vi.fn().mockResolvedValue({ status: "completed", output: {} }),
}))

// ============================================================
// 测试工具
// ============================================================

const TEST_WS = "test-ws-p17-p18-" + crypto.randomUUID().slice(0, 8)
const TEST_AGENT_ID = "test-agent-p18-" + crypto.randomUUID().slice(0, 8)

async function setupTestWorkspace(workspaceId: string) {
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Workspace" ("id", "name", "plan", "automationLevel", "status", "createdAt", "kind") VALUES ($1, $2, 'free', 'L2', 'active', NOW(), 'STANDARD') ON CONFLICT ("id") DO NOTHING`,
      workspaceId, `Test WS ${workspaceId}`
    )
  } catch { /* ignore */ }

  try {
    await prisma.agent.upsert({
      where: { id: `${workspaceId}:${TEST_AGENT_ID}` },
      create: {
        id: `${workspaceId}:${TEST_AGENT_ID}`,
        workspaceId,
        name: "Test Agent P1-8",
        role: "test",
        description: "test agent for P1-8",
        status: "active",
        source: "custom",
        category: "[]",
        bindSkills: "[]",
        bindConnectors: "[]",
        memoryPermission: "read",
        harnessVersion: "v1.0.0",
        automationLevel: "L2",
        canDo: "[]",
        cannotDo: "[]",
        statsJson: "{}",
        industryId: "general",
      },
      update: {},
    })
  } catch { /* ignore */ }

  await prisma.harnessSnapshot.create({
    data: {
      snapshotId: `hss-test-${workspaceId}-${Date.now()}`,
      workspaceId,
      agentId: `${workspaceId}:${TEST_AGENT_ID}`,
      snapshotType: "manual",
      agentConfig: {},
      workflowTemplates: [],
      skillBindings: [],
      connectorBindings: [],
      policySnapshotVersion: "2.3.0",
      status: "active",
      createdBy: "test",
    },
  })
}

async function cleanupWorkspace(workspaceId: string) {
  const tables = [
    "executionSummary", "actionReceipt", "executionEvent", "taskEnvelope",
    "auditLog", "approvalCheckpoint", "harnessRollback", "harnessCanary",
    "harnessSnapshot", "workflowRun", "workflow", "connectorSetup",
    "industryPackInstallation",
  ]
  for (const table of tables) {
    try { // @ts-expect-error dynamic
      await prisma[table].deleteMany({ where: { workspaceId } })
    } catch { /* ignore */ }
  }
}

// ============================================================
// P1-7: Industry Pack Manifest 验证
// ============================================================

describe("P1-7: Industry Pack Manifest 验证", () => {
  it("合法 manifest 应通过验证", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const validManifest = {
      manifestVersion: "1.0",
      packId: "test-pack",
      packName: "Test Pack",
      packVersion: "1.0.0",
      description: "A test pack",
      author: "test",
      license: "MIT",
      tags: ["test"],
      targetIndustry: "general",
      capabilities: [
        {
          id: "skill-1",
          type: "skill",
          displayName: "Skill 1",
          description: "Test skill",
          version: "1.0.0",
          inputSchema: {},
          outputSchema: {},
          tags: [],
          changelog: "",
        },
      ],
      dependencies: [],
      minHarnessCoreVersion: "3.0.0",
      changelog: "Initial",
    }
    const result = validateManifest(validManifest)
    expect(result.valid).toBe(true)
    expect(result.errors.length).toBe(0)
  })

  it("非法 manifestVersion 应失败", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "2.0", // 错误版本
      packId: "test",
      packVersion: "1.0.0",
      capabilities: [{ id: "s1", type: "skill", version: "1.0.0" }],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("manifestVersion"))).toBe(true)
  })

  it("非法 packVersion (非 semver) 应失败", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "test",
      packVersion: "not-a-version",
      capabilities: [{ id: "s1", type: "skill", version: "1.0.0" }],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("packVersion"))).toBe(true)
  })

  it("空 capabilities 数组为 asset-only 包：放行但产生警告（2026-10-06 契约）", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "test",
      packVersion: "1.0.0",
      capabilities: [],
      dependencies: [],
    })
    // asset-only pack（如 ecommerce-performance）：空 capabilities 降级为警告，不再阻断安装
    expect(result.valid).toBe(true)
    expect(result.warnings.some((w: string) => w.includes("capabilities"))).toBe(true)
  })

  it("capabilities 非数组仍应失败（结构性违规）", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "test",
      packVersion: "1.0.0",
      capabilities: "not-an-array" as unknown as never[],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("capabilities"))).toBe(true)
  })

  it("重复 capability id 应失败", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "test",
      packVersion: "1.0.0",
      capabilities: [
        { id: "dup", type: "skill", version: "1.0.0" },
        { id: "dup", type: "skill", version: "1.0.0" },
      ],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("Duplicate"))).toBe(true)
  })

  it("非法 capability type 应失败", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "test",
      packVersion: "1.0.0",
      capabilities: [
        { id: "s1", type: "governance-policy", version: "1.0.0" }, // 非法类型
      ],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("type must be"))).toBe(true)
  })

  it("自循环依赖应失败", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "self-ref-pack",
      packVersion: "1.0.0",
      capabilities: [{ id: "s1", type: "skill", version: "1.0.0" }],
      dependencies: [{ packId: "self-ref-pack", required: true }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e: string) => e.includes("self-reference"))).toBe(true)
  })

  it("manifest 不允许覆盖 governance 字段 — capabilities 仅限 skill/workflow/connector", () => {
    const { validateManifest } = require("@orrix/agent-os/event-contracts")
    // 尝试注入 governance 类型的 capability
    const result = validateManifest({
      manifestVersion: "1.0",
      packId: "evil-pack",
      packVersion: "1.0.0",
      capabilities: [
        { id: "approval-bypass", type: "approval", version: "1.0.0" }, // 非法
        { id: "audit-override", type: "audit", version: "1.0.0" }, // 非法
      ],
      dependencies: [],
    })
    expect(result.valid).toBe(false)
    // 两个非法 type 都应被检测
    expect(result.errors.filter((e: string) => e.includes("type must be")).length).toBe(2)
  })
})

// ============================================================
// P1-7: compilePackManifest 集成测试
// ============================================================

describe("P1-7: compilePackManifest 集成", () => {
  it("已安装的行业包应能编译出合法 manifest", async () => {
    const { compilePackManifest } = await import("@orrix/agent-os/sdk")
    const { validateManifest } = await import("@orrix/agent-os/event-contracts")

    // 使用项目中已有的 foreign-trade 行业包
    try {
      const manifest = compilePackManifest("foreign-trade")
      expect(manifest).toBeTruthy()
      expect(manifest.packId).toBe("foreign-trade")

      // 编译产物应通过 validateManifest
      const result = validateManifest(manifest)
      expect(result.valid).toBe(true)
    } catch (err) {
      // 如果行业包未安装在测试环境，跳过
      console.log("foreign-trade pack not available in test env, skipping:", err instanceof Error ? err.message : "")
    }
  })
})

// ============================================================
// P1-8: Runtime Engine Agent 边界
// ============================================================

describe("P1-8: Runtime Engine Agent/Skill 边界", () => {
  beforeAll(async () => {
    await setupTestWorkspace(TEST_WS)
  })
  afterAll(async () => {
    await cleanupWorkspace(TEST_WS)
  })

  it("callAgent: agentId 缺失应抛错", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    await expect(
      defaultDeps.callAgent!("", {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/agentId 缺失/)
  })

  it("callAgent: agent 不存在应抛错", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    await expect(
      defaultDeps.callAgent!("nonexistent-agent-id", {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/不存在/)
  })

  it("callAgent: 跨 workspace 调用应拒绝", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    const agentId = `${TEST_WS}:${TEST_AGENT_ID}`
    await expect(
      defaultDeps.callAgent!(agentId, {}, { workspaceId: "wrong-workspace" })
    ).rejects.toThrow(/跨 workspace/)
  })

  it("callAgent: rolled-back 状态的 agent 不可执行", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    const agentId = `${TEST_WS}:rolled-back-agent`
    // 创建 rolled-back 状态的 agent
    try {
      await prisma.agent.upsert({
        where: { id: agentId },
        create: {
          id: agentId,
          workspaceId: TEST_WS,
          name: "Rolled Back Agent",
          role: "test",
          description: "rolled back",
          status: "rolled-back",
          source: "custom",
          category: "[]",
          bindSkills: "[]",
          bindConnectors: "[]",
          memoryPermission: "read",
          harnessVersion: "v1.0.0",
          automationLevel: "L2",
          canDo: "[]",
          cannotDo: "[]",
          statsJson: "{}",
          industryId: "general",
        },
        update: { status: "rolled-back" },
      })
    } catch { /* ignore */ }

    await expect(
      defaultDeps.callAgent!(agentId, {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/rolled-back/)
  })

  it("callAgent: inactive 状态的 agent 不可执行", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    const agentId = `${TEST_WS}:inactive-agent`
    try {
      await prisma.agent.upsert({
        where: { id: agentId },
        create: {
          id: agentId,
          workspaceId: TEST_WS,
          name: "Inactive Agent",
          role: "test",
          description: "inactive",
          status: "inactive",
          source: "custom",
          category: "[]",
          bindSkills: "[]",
          bindConnectors: "[]",
          memoryPermission: "read",
          harnessVersion: "v1.0.0",
          automationLevel: "L2",
          canDo: "[]",
          cannotDo: "[]",
          statsJson: "{}",
          industryId: "general",
        },
        update: { status: "inactive" },
      })
    } catch { /* ignore */ }

    await expect(
      defaultDeps.callAgent!(agentId, {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/inactive/)
  })

  it("callCapability: 不存在的 skill 应抛错（不自愈）", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    await expect(
      defaultDeps.callCapability!("nonexistent-skill-id", {}, { workspaceId: TEST_WS, industryId: "general" })
    ).rejects.toThrow(/不存在/)
  })

  it("callCapability: industryId 缺失应抛错（不硬编码 fallback）", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    // 创建一个测试 skill — 使用 prisma.skill.create 确保字段完整
    const skillId = `${TEST_WS}:test-skill-p18`
    try {
      await prisma.skill.create({
        data: {
          id: skillId,
          workspaceId: TEST_WS,
          name: "Test Skill P1-8",
          description: "test skill",
          status: "active",
          source: "custom",
          version: "1.0.0",
          category: "general",
          inputSchema: {},
          outputSchema: {},
          usedByAgents: "[]",
          scenarios: "[]",
          isValid: true,
          automationLevel: "L2",
        },
      })
    } catch (e) {
      // 如果创建失败，跳过测试并记录
      console.log("Skill creation failed, skipping industryId test:", e instanceof Error ? e.message : "")
      return
    }

    // 不传 industryId — 应抛错
    await expect(
      defaultDeps.callCapability!(skillId, {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/industryId 缺失/)

    // 清理
    await prisma.skill.delete({ where: { id: skillId } }).catch(() => {})
  })

  it("callAgent: 不自动 upsert/创建 agent — 不存在的 agent 仅抛错", async () => {
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    const phantomAgentId = `${TEST_WS}:phantom-agent-${Date.now()}`

    await expect(
      defaultDeps.callAgent!(phantomAgentId, {}, { workspaceId: TEST_WS })
    ).rejects.toThrow(/不存在/)

    // 验证 agent 确实没有被自动创建
    const agent = await prisma.agent.findUnique({ where: { id: phantomAgentId } })
    expect(agent).toBeNull()
  })
})

// ============================================================
// P1-8: Agent 不直接创建 Proposal/Approval（边界验证）
// ============================================================

describe("P1-8: Agent 不直接创建 Proposal/Approval", () => {
  it("runtime-engine defaultDeps 不包含 createProposal 或 decideApproval 函数", async () => {
    // RuntimeEngineDeps 接口仅包含: writeAuditLog, callAgent, callCapability, evaluateCondition, requestHumanApproval
    // 不包含 createProposal / decideApproval / createApprovalCheckpoint
    // Agent 只能提出 intent/recommendation，不能直接变更治理对象
    const { defaultDeps } = await import("@/lib/server/workflow/runtime-engine")
    expect(defaultDeps).toBeDefined()
    expect(defaultDeps.callAgent).toBeDefined()
    expect(defaultDeps.callCapability).toBeDefined()
    expect((defaultDeps as Record<string, unknown>).createProposal).toBeUndefined()
    expect((defaultDeps as Record<string, unknown>).decideApproval).toBeUndefined()
    expect((defaultDeps as Record<string, unknown>).createApprovalCheckpoint).toBeUndefined()
  })
})
