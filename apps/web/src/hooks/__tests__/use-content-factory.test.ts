/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 内容工厂编排层回归测试（阶段 1.5）
 *
 * 覆盖三类回归点（2026-08-17 修复链）：
 *   1. humanizeFactoryError 错误人性化映射（1.4）
 *   2. runtime-engine mapNodeType：data-write/task → noop（决策3派发 500 修复）
 *   3. feedback-service dispatchNextAfterApproval：content-factory workflow 懒注册
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({
  approvalCheckpointFindFirst: vi.fn(),
  workflowFindFirst: vi.fn(),
  workflowUpsert: vi.fn(),
  dispatchEnvelope: vi.fn(),
  writeAuditLog: vi.fn(),
  compilePackManifest: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: { findFirst: (...a: any[]) => mocks.approvalCheckpointFindFirst(...a) },
    workflow: {
      findFirst: (...a: any[]) => mocks.workflowFindFirst(...a),
      upsert: (...a: any[]) => mocks.workflowUpsert(...a),
    },
  },
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: any[]) => mocks.writeAuditLog(...a),
}))
vi.mock("@/lib/server/workflow/runtime-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/workflow/runtime-engine")>()
  return {
    ...actual,
    dispatchEnvelope: (...a: any[]) => mocks.dispatchEnvelope(...a),
  }
})
vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: vi.fn(),
}))
vi.mock("@hermesclaw/industry-pack-sdk", () => ({
  compilePackManifest: (...a: any[]) => mocks.compilePackManifest(...a),
}))

import { humanizeFactoryError } from "../use-content-factory"
import { mapNodeType, SUPPORTED_NODE_TYPES } from "@/lib/server/workflow/runtime-engine"
import { dispatchNextAfterApproval } from "@/lib/server/growth/feedback-service"

beforeEach(() => {
  vi.clearAllMocks()
})

// ── 1. 错误人性化（1.4）─────────────────────────────────────────
describe("humanizeFactoryError：服务层 failureReason → 用户可读引导", () => {
  it("licenseNote 缺失 → 引导填写授权声明", () => {
    expect(humanizeFactoryError("ingest", "licenseNote is required")).toContain("授权声明")
  })

  it("Persona 缺失 → 引导刷新加载人设", () => {
    expect(humanizeFactoryError("script", "Persona 不存在")).toContain("人设档案")
  })

  it("evidenceRefs 缺失 → 引导上传证据（无证据即拒绝）", () => {
    expect(humanizeFactoryError("script", "evidenceRefs 为空")).toContain("事实依据")
  })

  it("禁用主张 → 引导修改卖点", () => {
    expect(humanizeFactoryError("script", "命中禁用主张：绝对化用语")).toContain("禁用主张")
  })

  it("成本熔断 → 引导调整预算/候选数", () => {
    expect(humanizeFactoryError("shots", "预估成本超预算已熔断")).toContain("熔断")
  })

  it("阶段前缀：生产阶段错误带阶段标签，profiles/approval 不带", () => {
    expect(humanizeFactoryError("deconstruct", "transcript 为空")).toMatch(/^反拆结构失败：/)
    expect(humanizeFactoryError("profiles", "HTTP 500")).not.toMatch(/失败：/)
  })

  it("未知错误 → 原样透出（兜底）", () => {
    expect(humanizeFactoryError("compose", "ffmpeg exit 1")).toBe("合成成片失败：ffmpeg exit 1")
  })

  it("4.4 MEMBER 跨人审批 403 → 引导由提交人或管理员审批", () => {
    const msg = humanizeFactoryError("shots", "Forbidden: MEMBER cannot approve tasks requested by other users")
    expect(msg).toContain("权限不足")
    expect(msg).toContain("ADMIN/OWNER")
  })
})

// ── 2. mapNodeType 节点类型映射（决策3派发 500 修复）────────────
describe("mapNodeType：DAG 声明性节点 → noop 直通", () => {
  it("data-write（抽卡选片）→ noop，且 noop 在支持列表", () => {
    expect(mapNodeType("data-write")).toBe("noop")
    expect(SUPPORTED_NODE_TYPES).toContain("noop")
  })

  it("task（内部动作声明）→ noop", () => {
    expect(mapNodeType("task")).toBe("noop")
  })

  it("既有映射不回归：skill/agent/connector", () => {
    expect(mapNodeType("skill")).toBe("skill-call")
    expect(mapNodeType("agent")).toBe("agent-call")
    expect(mapNodeType("connector")).toBe("connector-call")
    expect(mapNodeType("human-approval")).toBe("human-approval")
  })

  it("未知类型原样返回（保持校验兜底抛 WorkflowNodeNotSupportedError）", () => {
    expect(mapNodeType("quantum-call")).toBe("quantum-call")
  })
})

// ── 3. dispatchNextAfterApproval 懒注册（存量 workspace 补齐）───
describe("dispatchNextAfterApproval：content-factory workflow 懒注册", () => {
  const approvedCp = { checkpointId: "acp-1", decision: "approved" }

  it("检查点未批准 → 拒绝派发", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue({ decision: "pending" })
    await expect(
      dispatchNextAfterApproval("ws-1", "u-1", "acp-1", {}),
    ).rejects.toThrow(/未批准/)
    expect(mocks.workflowFindFirst).not.toHaveBeenCalled()
  })

  it("workflow 已注册 → 直接派发，不触发懒注册", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue(approvedCp)
    mocks.workflowFindFirst.mockResolvedValue({ id: "ws-1:content-factory", name: "IP 内容工厂工作流" })
    mocks.dispatchEnvelope.mockResolvedValue({ run: { runId: "run-x" } })

    const result = await dispatchNextAfterApproval("ws-1", "u-1", "acp-1", { suggestion: "s" })
    expect(result.workflowRunId).toBe("run-x")
    expect(mocks.workflowUpsert).not.toHaveBeenCalled()
  })

  it("workflow 未注册（存量安装）→ 从行业包懒注册后派发", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue(approvedCp)
    mocks.workflowFindFirst.mockResolvedValue(null)
    mocks.workflowUpsert.mockResolvedValue({ id: "ws-1:content-factory", name: "IP 内容工厂工作流" })
    mocks.compilePackManifest.mockReturnValue({
      capabilities: [
        { id: "outbound", type: "workflow", displayName: "Outbound" },
        {
          id: "content-factory",
          type: "workflow",
          displayName: "IP 内容工厂工作流",
          description: "反拆→分发→监控",
          workflowDefinition: { nodes: [{ id: "ingest" }], edges: [] },
        },
      ],
    })
    mocks.dispatchEnvelope.mockResolvedValue({ run: { runId: "run-lazy" } })

    const result = await dispatchNextAfterApproval("ws-1", "u-1", "acp-1", { suggestion: "s" })

    // 懒注册 upsert：id 带 workspace 前缀 + DAG nodes/edges 落库
    expect(mocks.workflowUpsert).toHaveBeenCalledTimes(1)
    const arg = mocks.workflowUpsert.mock.calls[0][0]
    expect(arg.where).toEqual({ id: "ws-1:content-factory" })
    expect(arg.create.name).toBe("IP 内容工厂工作流")
    expect(arg.create.industryId).toBe("foreign-trade")
    expect(JSON.parse(arg.create.nodes)).toEqual([{ id: "ingest" }])

    // 派发携带懒注册返回的 workflow
    expect(mocks.dispatchEnvelope).toHaveBeenCalledTimes(1)
    expect(mocks.dispatchEnvelope.mock.calls[0][0].workflowId).toBe("ws-1:content-factory")
    expect(result.workflowRunId).toBe("run-lazy")

    // 懒注册留审计痕
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ targetType: "workflow" }))
  })

  it("行业包缺 content-factory 定义 → 结构化报错（需更新 industry-packs）", async () => {
    mocks.approvalCheckpointFindFirst.mockResolvedValue(approvedCp)
    mocks.workflowFindFirst.mockResolvedValue(null)
    mocks.compilePackManifest.mockReturnValue({ capabilities: [] })

    await expect(
      dispatchNextAfterApproval("ws-1", "u-1", "acp-1", {}),
    ).rejects.toThrow(/缺少 content-factory 工作流定义/)
  })
})
