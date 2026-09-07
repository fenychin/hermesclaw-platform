/**
 * P0-3 修复回归测试：runAgent 资产只读化（2026-09-07）
 *
 * 验证目标：
 * 1. Workflow 资产行缺失时 runAgent 失败退出——禁止现场创建（原 P0-3：卸载后心跳
 *    会现场重建 Workflow 资产行，导致跨生命周期数据污染）
 * 2. 缺失时写 pack.runtime.asset-missing 高风险审计，携带 scoped id 与租户上下文
 * 3. 查找顺序回归（2026-09-07 顺序倒置）：scoped 主键 `${workspaceId}:${dagId}` 优先，
 *    name 兜底且按 updatedAt 倒序确定性命中（历史遗留同名行不再与正牌资产随机竞态）
 * 4. 资产存在（无论 scoped id 命中还是 name 兜底命中）时全程不调用 workflow.create
 *
 * 运行方式:
 *   cd apps/web && npx vitest run src/lib/server/agent-runtime/__tests__/agent-runner.test.ts
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workflow: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
    },
    workflowRun: {
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    },
    artifact: { create: vi.fn().mockResolvedValue({}) },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/server/memory/agent-memory-service", () => ({
  recallAgentMemory: vi.fn().mockResolvedValue({
    hitCount: 0,
    topK: 0,
    memoryContextBlock: "",
    memoryRefs: [],
  }),
  writeSkillMemory: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/server/agent-runtime/skill-executor", () => ({
  SKILL_EXEC_MAP: {},
  emitAgentHeartbeat: vi.fn(),
}))

vi.mock("@orrix/agent-os/sdk", () => ({
  loadIndustryManifest: vi.fn().mockReturnValue({}),
  loadIndustryAgents: vi.fn(),
  loadIndustryWorkflowDag: vi.fn(),
}))

vi.mock("@orrix/agent-os/kernel/orchestration", () => ({
  runDag: vi.fn(),
  buildDagFromWorkflowTemplate: vi.fn((steps: Array<Record<string, unknown>>) =>
    steps.map((s) => ({ ...s })),
  ),
}))

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { runAgent } from "@/lib/server/agent-runtime/agent-runner"
import { loadIndustryAgents, loadIndustryWorkflowDag } from "@orrix/agent-os/sdk"
import { runDag } from "@orrix/agent-os/kernel/orchestration"

const findFirstWorkflow = vi.mocked(prisma.workflow.findFirst)
const findUniqueWorkflow = vi.mocked(prisma.workflow.findUnique)
const createWorkflow = vi.mocked(prisma.workflow.create)
const createWorkflowRun = vi.mocked(prisma.workflowRun.create)
const runDagMock = vi.mocked(runDag)

// loader 写入 Workflow 行的格式依据：id = `${workspaceId}:${entry.id}`（entry.id === dagFile.id）
const DAG_FILE = {
  id: "wf-market",
  name: "市场扫描",
  templateId: "wf-market",
  nodes: [],
  edges: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(loadIndustryAgents).mockReturnValue([
    { id: "agent-market-x", templateId: "wf-market" },
  ] as never)
  vi.mocked(loadIndustryWorkflowDag).mockReturnValue(DAG_FILE as never)
})

describe("P0-3: Workflow 资产缺失 → 拒绝现场创建", () => {
  it("name 与 scoped id 均未命中时 failed 退出，不创建任何资产行，写高风险审计", async () => {
    findFirstWorkflow.mockResolvedValue(null)
    findUniqueWorkflow.mockResolvedValue(null)

    const result = await runAgent({ agentId: "market", packId: "pack-x", workspaceId: "ws-1" })

    expect(result.status).toBe("failed")
    expect(createWorkflow).not.toHaveBeenCalled()
    expect(createWorkflowRun).not.toHaveBeenCalled()
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: "system",
        action: "pack.runtime.asset-missing",
        riskLevel: "high",
        targetType: "workflow",
        targetId: "wf-market",
        workspaceId: "ws-1",
        detail: expect.stringContaining("ws-1:wf-market"),
      }),
    )
  })

  it("scoped id 命中正牌包资产时直接复用，不查 name 兜底也不创建资产行", async () => {
    findUniqueWorkflow.mockResolvedValue({ id: "ws-1:wf-market", name: "市场扫描" } as never)
    runDagMock.mockResolvedValue({
      status: "completed",
      nodeResults: new Map(),
      durationMs: 3,
    } as never)

    const result = await runAgent({ agentId: "market", packId: "pack-x", workspaceId: "ws-1" })

    expect(findFirstWorkflow).not.toHaveBeenCalled()
    expect(createWorkflow).not.toHaveBeenCalled()
    expect(createWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workflowId: "ws-1:wf-market" }),
      }),
    )
    expect(result.status).toBe("completed")
  })

  it("scoped id 未命中时按 name 兜底查找（updatedAt 倒序，确定性命中最新行）", async () => {
    findUniqueWorkflow.mockResolvedValue(null)
    findFirstWorkflow.mockResolvedValue({ id: "legacy-row", name: "市场扫描" } as never)
    runDagMock.mockResolvedValue({
      status: "completed",
      nodeResults: new Map(),
      durationMs: 3,
    } as never)

    const result = await runAgent({ agentId: "market", packId: "pack-x", workspaceId: "ws-1" })

    expect(findFirstWorkflow).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", name: "市场扫描" },
      orderBy: { updatedAt: "desc" },
    })
    expect(createWorkflow).not.toHaveBeenCalled()
    expect(createWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workflowId: "legacy-row" }),
      }),
    )
    expect(result.status).toBe("completed")
  })

  it("scoped id 精确携带 workspaceId，杜绝跨租户命中", async () => {
    findFirstWorkflow.mockResolvedValue(null)
    findUniqueWorkflow.mockResolvedValue(null)

    await runAgent({ agentId: "market", packId: "pack-x", workspaceId: "tenant-42" })

    expect(findUniqueWorkflow).toHaveBeenCalledWith({ where: { id: "tenant-42:wf-market" } })
  })
})
