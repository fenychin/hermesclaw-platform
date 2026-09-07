/**
 * P0-2 修复回归测试：心跳调度器安装记录驱动（2026-09-07）
 *
 * 验证目标：
 * 1. getInstalledWorkspaceIds / resolveInstalledPackId 仅认 status='installed'
 *    （一条查询同时覆盖 uninstall→'uninstalled' 与 deactivate→'paused' 两条生命周期出口）
 * 2. executeAgent 按 IndustryPackInstallation 安装态过滤租户——未安装/已停用的租户
 *    不被执行、不落审计（skip 不写审计：审计写入本身也是对未安装租户账本的数据写入）
 * 3. startHeartbeatScheduler 空 packId 拒绝启动（AGENTS.md L1119 红线：禁止行业包硬编码）
 * 4. stopHeartbeatSchedulerForPackIfIdle 仅在该包全库无安装租户时停机
 * 5. getSchedulerStatus().running 反映真实执行状态（原硬编码 true 的回归）
 *
 * 运行方式:
 *   cd apps/web && npx vitest run src/lib/server/agent-runtime/__tests__/heartbeat-scheduler.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    industryPackInstallation: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    workspaceMember: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/server/agent-runtime/agent-runner", () => ({
  runAgent: vi.fn(),
}))

vi.mock("@orrix/agent-os/sdk", () => ({
  loadIndustryManifest: vi.fn(),
}))

vi.mock("@orrix/agent-os/adapter", () => ({
  startIntelMockGenerator: vi.fn(),
  isIntelMockRunning: vi.fn().mockReturnValue(false),
}))

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { runAgent } from "@/lib/server/agent-runtime/agent-runner"
import { loadIndustryManifest } from "@orrix/agent-os/sdk"
import {
  getInstalledWorkspaceIds,
  resolveInstalledPackId,
  startHeartbeatScheduler,
  stopHeartbeatScheduler,
  stopHeartbeatSchedulerForPackIfIdle,
  getSchedulerStatus,
  isSchedulerRunning,
} from "../heartbeat-scheduler"

const PACK_ID = "pack-under-test"

const findInstallations = vi.mocked(prisma.industryPackInstallation.findMany)
const findFirstInstallation = vi.mocked(prisma.industryPackInstallation.findFirst)
const findMembers = vi.mocked(prisma.workspaceMember.findMany)
const loadManifest = vi.mocked(loadIndustryManifest)
const runAgentMock = vi.mocked(runAgent)

function mockManifest(bindings: Array<Record<string, unknown>>) {
  loadManifest.mockReturnValue({ packId: PACK_ID, agentBindings: bindings } as never)
}

function binding(agentId: string, intervalSec: number) {
  return {
    agentId,
    panelId: "p",
    label: agentId,
    heartbeatIntervalSec: intervalSec,
    automationLevel: "L1",
    triggerType: "heartbeat",
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  // 防止外部环境设 DISABLE_INTEL_AGENTS=true 导致 startHeartbeatScheduler 静默跳过
  vi.stubEnv("DISABLE_INTEL_AGENTS", "")
  findInstallations.mockResolvedValue([])
  findFirstInstallation.mockResolvedValue(null)
  findMembers.mockResolvedValue([])
})

afterEach(() => {
  stopHeartbeatScheduler()
  vi.unstubAllEnvs()
})

describe("P0-2: 安装态查询函数", () => {
  it("getInstalledWorkspaceIds 仅查询 status='installed' 的安装记录", async () => {
    findInstallations.mockResolvedValue([{ workspaceId: "ws-a" }] as never)

    const result = await getInstalledWorkspaceIds(PACK_ID)

    expect(findInstallations).toHaveBeenCalledWith({
      where: { packId: PACK_ID, status: "installed" },
      select: { workspaceId: true },
    })
    expect(result.has("ws-a")).toBe(true)
  })

  it("resolveInstalledPackId 按 workspaceId + installed + 最近安装派生 packId", async () => {
    findFirstInstallation.mockResolvedValue({ packId: PACK_ID } as never)

    const result = await resolveInstalledPackId("ws-a")

    expect(findFirstInstallation).toHaveBeenCalledWith({
      where: { status: "installed", workspaceId: "ws-a" },
      orderBy: { installedAt: "desc" },
      select: { packId: true },
    })
    expect(result).toBe(PACK_ID)
  })

  it("resolveInstalledPackId 无安装记录时返回 null（调用方不得启动调度）", async () => {
    expect(await resolveInstalledPackId()).toBeNull()
  })
})

describe("P0-2: 调度器启动防线", () => {
  it("空 packId 拒绝启动", () => {
    startHeartbeatScheduler("")
    expect(isSchedulerRunning()).toBe(false)
  })

  it("heartbeatIntervalSec=0 的 Agent（A4 类）永不自动注册", () => {
    mockManifest([binding("A1", 30), binding("A4", 0)])
    startHeartbeatScheduler(PACK_ID)
    expect(getSchedulerStatus().map((s) => s.agentId)).toEqual(["A1"])
  })
})

describe("P0-2: executeAgent 按安装态过滤租户", () => {
  it("未安装/已停用的租户不被执行、不落审计", async () => {
    mockManifest([binding("A1", 30)])
    findMembers.mockResolvedValue([
      { workspaceId: "ws-installed" },
      { workspaceId: "ws-paused" },
    ] as never)
    findInstallations.mockResolvedValue([{ workspaceId: "ws-installed" }] as never)
    runAgentMock.mockResolvedValue({
      agentId: "A1",
      runId: "r1",
      status: "completed",
      durationMs: 1,
      nodeCount: 1,
      workflowRunId: "r1",
    })

    startHeartbeatScheduler(PACK_ID)

    await vi.waitFor(() => expect(runAgentMock).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(runAgentMock).toHaveBeenCalledWith({
      agentId: "A1",
      packId: PACK_ID,
      workspaceId: "ws-installed",
    })

    await vi.waitFor(() => expect(getSchedulerStatus()[0]?.runCount).toBe(1), { timeout: 5000 })
    expect(getSchedulerStatus()[0]?.running).toBe(false)

    // 仅对已安装租户落账；skip 不写审计（未安装租户账本零写入）
    expect(writeAuditLog).toHaveBeenCalledTimes(1)
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-installed" }),
    )
  })

  it("workspace 枚举按成员关系查询（多租户来源正确）", async () => {
    mockManifest([binding("A1", 30)])
    startHeartbeatScheduler(PACK_ID)
    await vi.waitFor(() => expect(findMembers).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(findMembers).toHaveBeenCalledWith({
      distinct: ["workspaceId"],
      select: { workspaceId: true },
      orderBy: { workspaceId: "asc" },
    })
  })

  it("getSchedulerStatus().running 空闲时为 false（硬编码 true 回归）", async () => {
    mockManifest([binding("A1", 30)])
    startHeartbeatScheduler(PACK_ID)
    // 启动即触发首次 dispatch（同步段置 running=true）；等待其异步结束后 running
    // 必须回落为 false——若 getSchedulerStatus 回归硬编码 true，此断言将超时失败
    await vi.waitFor(() => expect(getSchedulerStatus()[0]?.running).toBe(false), { timeout: 5000 })
  })
})

describe("P0-2: stopHeartbeatSchedulerForPackIfIdle", () => {
  it("调度器未启动时返回 false", async () => {
    expect(await stopHeartbeatSchedulerForPackIfIdle(PACK_ID)).toBe(false)
  })

  it("packId 与当前调度包不匹配时返回 false 且保持运行", async () => {
    mockManifest([binding("A1", 30)])
    startHeartbeatScheduler(PACK_ID)
    expect(await stopHeartbeatSchedulerForPackIfIdle("other-pack")).toBe(false)
    expect(isSchedulerRunning()).toBe(true)
  })

  it("仍有租户处于 installed 状态时保持调度（其余租户可能仍在使用）", async () => {
    mockManifest([binding("A1", 30)])
    startHeartbeatScheduler(PACK_ID)
    findInstallations.mockResolvedValue([{ workspaceId: "ws-a" }] as never)
    expect(await stopHeartbeatSchedulerForPackIfIdle(PACK_ID)).toBe(false)
    expect(isSchedulerRunning()).toBe(true)
  })

  it("全库无安装租户时停止调度器并返回 true", async () => {
    mockManifest([binding("A1", 30)])
    startHeartbeatScheduler(PACK_ID)
    findInstallations.mockResolvedValue([])
    expect(await stopHeartbeatSchedulerForPackIfIdle(PACK_ID)).toBe(true)
    expect(isSchedulerRunning()).toBe(false)
  })
})
