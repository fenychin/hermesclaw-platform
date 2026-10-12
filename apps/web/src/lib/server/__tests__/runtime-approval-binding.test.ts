/**
 * M7 Runtime 审批绑定单元测试
 *
 * 覆盖 Hermes 侧和 OpenClaw 侧审批前置拦截的核心逻辑：
 * - 高风险操作分类的正确性
 * - 审批请求的创建与状态流转
 * - 审批通过/拒绝的执行/不执行验证
 * - 正常自动化路径不受影响
 * - Rollback 联动触发
 *
 * @module apps/web
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  RuntimeRiskyOperation,
  requiresApproval,
  deriveRiskLevel,
  getExecutionDomain,
  requestRuntimeApproval,
  resolveRuntimeApproval,
  executeApprovedRuntimeAction,
  listPendingRuntimeApprovals,
  getRuntimeApprovalRequest,
} from "@/lib/server/runtime-approval-binding"
import type { RuntimeApprovalRequest } from "@/lib/server/runtime-approval-binding"

// ============================================================
// Mock Prisma（避免真实 DB 依赖）
// ============================================================

const mockCreatedCheckpoints = new Map<string, any>()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findUnique: vi.fn().mockImplementation((args: any) => {
        // 从 mock 缓存中返回（模拟首次查询 + approve 时的二次查询）
        const checkpointId = args.where?.checkpointId
        if (checkpointId) {
          const cached = mockCreatedCheckpoints.get(checkpointId)
          if (cached) return Promise.resolve(cached)
        }
        return Promise.resolve(null)
      }),
      create: vi.fn().mockImplementation((args: any) => {
        const data = args.data ?? {}
        const record = {
          id: "mock-id",
          checkpointId: data.checkpointId ?? "acp-mock",
          workspaceId: data.workspaceId ?? "ws-test",
          taskId: data.taskId ?? null,
          workflowRunId: data.workflowRunId ?? null,
          proposalId: data.proposalId ?? null,
          decision: data.decision ?? "pending",
          triggerReason: data.triggerReason ?? "risk.level.high",
          riskLevel: data.riskLevel ?? "high",
          automationLevel: data.automationLevel ?? "L3",
          actionSummary: data.actionSummary ?? "test",
          inputSnapshot: data.inputSnapshot ?? {},
          policySnapshotVersion: data.policySnapshotVersion ?? "1.0.0",
          expiresAt: data.expiresAt ?? new Date(Date.now() + 86400000),
          requiredSigners: data.requiredSigners ?? null,
          signedList: data.signedList ?? null,
          decidedAt: null,
          decidedBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        // 缓存创建结果，以便后续 findUnique 查询
        mockCreatedCheckpoints.set(record.checkpointId, record)
        return Promise.resolve(record)
      }),
      update: vi.fn().mockImplementation((args: any) => {
        const data = args.data ?? {}
        const checkpointId = args.where?.checkpointId
        const existing = mockCreatedCheckpoints.get(checkpointId) ?? {}
        const updated = {
          ...existing,
          decision: data.decision ?? existing.decision,
          decidedAt: data.decidedAt ?? null,
          decidedBy: data.decidedBy ?? null,
          signedList: data.signedList ?? existing.signedList,
        }
        mockCreatedCheckpoints.set(checkpointId, updated)
        return Promise.resolve(updated)
      }),
      findFirst: vi.fn().mockImplementation((args: any) => {
        const checkpointId = args.where?.checkpointId
        if (checkpointId) {
          const cached = mockCreatedCheckpoints.get(checkpointId)
          if (cached) return Promise.resolve(cached)
        }
        return Promise.resolve(null)
      }),
    },
    // M8 前置任务新增：RuntimeApprovalExecution mock
    runtimeApprovalExecution: {
      create: vi.fn().mockImplementation((args: any) => {
        const data = args.data ?? {}
        return Promise.resolve({
          id: `exec-${data.checkpointId}`,
          checkpointId: data.checkpointId,
          workspaceId: data.workspaceId,
          executionStatus: data.executionStatus ?? "pending",
          executionResult: data.executionResult ?? null,
          executionError: data.executionError ?? null,
          compensationStatus: data.compensationStatus ?? "not_needed",
          compensationError: data.compensationError ?? null,
          executedAt: data.executedAt ?? null,
          completedAt: data.completedAt ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
      }),
      update: vi.fn().mockImplementation((args: any) => {
        const data = args.data ?? {}
        return Promise.resolve({
          id: "exec-mock",
          checkpointId: args.where?.checkpointId ?? "acp-mock",
          workspaceId: "ws-test",
          executionStatus: data.executionStatus ?? "pending",
          executionResult: data.executionResult ?? null,
          executionError: data.executionError ?? null,
          compensationStatus: data.compensationStatus ?? "not_needed",
          compensationError: data.compensationError ?? null,
          executedAt: data.executedAt ?? null,
          completedAt: data.completedAt ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
      }),
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

// ============================================================
// 测试套件
// ============================================================

const TEST_WS = "ws-m7-test"
const TEST_USER = "admin@hermesclaw.ai"

describe("M7 Runtime 审批绑定", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ==========================================================
  // 任务 2 验证：高风险操作分类
  // ==========================================================

  describe("高风险操作分类", () => {
    it("Hermes 侧 4 个操作都应被判定为需要审批", () => {
      const hermesOps = [
        RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION,
        RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
        RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
        RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      ]
      for (const op of hermesOps) {
        expect(requiresApproval(op)).toBe(true)
      }
    })

    it("OpenClaw 侧 3 个操作都应被判定为需要审批", () => {
      const openclawOps = [
        RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
        RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE,
        RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS,
      ]
      for (const op of openclawOps) {
        expect(requiresApproval(op)).toBe(true)
      }
    })

    it("正常操作（createLease / reclaimLease 等）不应被判定为需要审批", () => {
      const safeOps = [
        "runtime.lease.create",
        "runtime.lease.reclaim",
        "runtime.instance.drain",
        "runtime.heartbeat.report",
        "runtime.invoke",
        "openclaw.channel.send_message",
        "openclaw.gateway.health_check",
      ]
      for (const op of safeOps) {
        expect(requiresApproval(op)).toBe(false)
      }
    })

    it("deriveRiskLevel 应返回正确的风险等级", () => {
      expect(deriveRiskLevel(RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION)).toBe("critical")
      expect(deriveRiskLevel(RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE)).toBe("high")
      expect(deriveRiskLevel(RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE)).toBe("medium")
      expect(deriveRiskLevel(RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME)).toBe("high")
      expect(deriveRiskLevel(RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL)).toBe("critical")
      expect(deriveRiskLevel(RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE)).toBe("high")
      expect(deriveRiskLevel(RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS)).toBe("high")
    })

    it("getExecutionDomain 应正确区分 Hermes 和 OpenClaw 域", () => {
      expect(getExecutionDomain(RuntimeRiskyOperation.CROSS_TENANT_ISOLATION_EXCEPTION)).toBe("hermes")
      expect(getExecutionDomain(RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE)).toBe("hermes")
      expect(getExecutionDomain(RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL)).toBe("openclaw")
      expect(getExecutionDomain(RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE)).toBe("openclaw")
    })
  })

  // ==========================================================
  // 任务 3 验证：审批前置拦截（需要审批的操作）
  // ==========================================================

  describe("审批前置拦截（事前阻塞验证）", () => {
    it("需要审批的操作：requestRuntimeApproval 应返回 pending 状态", async () => {
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
        TEST_WS,
        TEST_USER,
        { targetLeaseId: "lease-001" },
      )

      expect(request.status).toBe("pending")
      // P0-F.1 修复后：checkpointId 由 createApprovalCheckpoint 统一入口生成（acp-{uuid}），不再使用 racp- 前缀
      expect(request.checkpointId).toMatch(/^acp-/)
      expect(request.operationType).toBe(RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE)
      expect(request.domain).toBe("hermes")
      expect(request.workspaceId).toBe(TEST_WS)
      expect(request.requestedBy).toBe(TEST_USER)
    })

    it("需要审批的操作：executor 在审批通过前不应被调用", async () => {
      const mockExecutor = vi.fn().mockResolvedValue({ success: true })
      const mockCompensator = vi.fn()

      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        TEST_WS,
        TEST_USER,
        { runtimeId: "rt-healthy" },
        mockExecutor,
        mockCompensator,
      )

      expect(request.status).toBe("pending")
      // executor 不应该被调用（审批还未通过）
      expect(mockExecutor).not.toHaveBeenCalled()
    })

    it("非高风险操作不应走审批路径：应抛出错误", async () => {
      await expect(
        requestRuntimeApproval(
          "runtime.lease.create" as any,
          TEST_WS,
          TEST_USER,
          {},
        ),
      ).rejects.toThrow("不在高风险操作清单中")
    })
  })

  // ==========================================================
  // 任务 3 验证：审批通过后的执行
  // ==========================================================

  describe("审批通过后执行", () => {
    it("审批通过 → executeApprovedRuntimeAction 应调用 executor", async () => {
      const mockExecutor = vi.fn().mockResolvedValue({
        success: true,
        result: { terminated: true, runtimeId: "rt-target" },
      })
      const mockCompensator = vi.fn()

      // 1. 发起审批请求
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        TEST_WS,
        TEST_USER,
        { runtimeId: "rt-target" },
        mockExecutor,
        mockCompensator,
      )

      // 2. 审批人批准
      const resolved = await resolveRuntimeApproval(
        request.checkpointId,
        "approved",
        TEST_USER,
      )
      expect(resolved.status).toBe("approved")

      // 3. 执行
      const execResult = await executeApprovedRuntimeAction(request.checkpointId)

      expect(execResult.success).toBe(true)
      expect(mockExecutor).toHaveBeenCalledTimes(1)
      // executor 被调用时 request 的 status 已变为 "executed"（在 executeApprovedRuntimeAction 中设置）
      expect(mockExecutor).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        }),
      )
      expect(mockCompensator).not.toHaveBeenCalled() // 成功时不触发补偿
    })

    it("审批通过后执行失败 → 应触发 compensator", async () => {
      const mockExecutor = vi.fn().mockResolvedValue({
        success: false,
        error: "Terminate 失败: runtime 进程无响应",
      })
      const mockCompensator = vi.fn()

      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        TEST_WS,
        TEST_USER,
        { runtimeId: "rt-stuck" },
        mockExecutor,
        mockCompensator,
      )

      await resolveRuntimeApproval(request.checkpointId, "approved", TEST_USER)
      const execResult = await executeApprovedRuntimeAction(request.checkpointId)

      expect(execResult.success).toBe(false)
      expect(mockCompensator).toHaveBeenCalledTimes(1)
      expect(mockCompensator).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        }),
        expect.stringContaining("Terminate 失败"),
      )
    })
  })

  // ==========================================================
  // 任务 3 验证：审批拒绝
  // ==========================================================

  describe("审批拒绝", () => {
    it("审批拒绝后 executor 不应被调用", async () => {
      const mockExecutor = vi.fn()
      const mockCompensator = vi.fn()

      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
        TEST_WS,
        TEST_USER,
        { newQuota: 100 },
        mockExecutor,
        mockCompensator,
      )

      const resolved = await resolveRuntimeApproval(
        request.checkpointId,
        "rejected",
        TEST_USER,
        "配额上调未经充分评估",
      )

      expect(resolved.status).toBe("rejected")
      expect(resolved.rejectionReason).toBe("配额上调未经充分评估")
      expect(mockExecutor).not.toHaveBeenCalled()
    })

    it("审批拒绝后 executeApprovedRuntimeAction 应返回失败", async () => {
      const mockExecutor = vi.fn()

      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
        TEST_WS,
        TEST_USER,
        { targetLeaseId: "lease-rejected" },
        mockExecutor,
      )

      await resolveRuntimeApproval(request.checkpointId, "rejected", TEST_USER, "不允许")

      // 拒绝后 registry 已清理，executeApprovedRuntimeAction 返回失败
      const execResult = await executeApprovedRuntimeAction(request.checkpointId)
      expect(execResult.success).toBe(false)
      // 错误信息可能是"未找到"（registry 已清理）或"状态为 rejected"
      expect(
        execResult.error?.includes("未找到") || execResult.error?.includes("rejected")
      ).toBe(true)
      expect(mockExecutor).not.toHaveBeenCalled()
    })
  })

  // ==========================================================
  // 任务 4 验证：OpenClaw 侧审批（跨域操作区分）
  // ==========================================================

  describe("OpenClaw 侧审批", () => {
    it("OpenClaw 侧操作应正确标注为 openclaw 域", async () => {
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
        TEST_WS,
        TEST_USER,
        { channel: "telegram" },
      )

      expect(request.domain).toBe("openclaw")
      expect(request.status).toBe("pending")
    })

    it("Hermes 侧和 OpenClaw 侧的操作应被正确区分", () => {
      const hermesOp = RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE
      const openclawOp = RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE

      expect(getExecutionDomain(hermesOp)).toBe("hermes")
      expect(getExecutionDomain(openclawOp)).toBe("openclaw")
      expect(getExecutionDomain(hermesOp)).not.toBe(getExecutionDomain(openclawOp))
    })
  })

  // ==========================================================
  // 任务 6 验证：正常自动化路径不被影响
  // ==========================================================

  describe("自动化路径不受影响（回归验证）", () => {
    it("正常的 createLease 操作字符串不应被 requiresApproval 匹配", () => {
      const normalOps = [
        "runtime.lease.create",
        "runtime.lease.granted",
        "runtime.lease.renewed",
        "runtime.lease.reclaimed",
        "runtime.heartbeat.healthy",
        "runtime.instance.draining",
        "runtime.invoke.accepted",
      ]
      for (const op of normalOps) {
        expect(requiresApproval(op)).toBe(false)
      }
    })

    it("只有明确列出的高风险操作才需要审批", () => {
      const allRiskyOps = Object.values(RuntimeRiskyOperation)
      // 确保枚举值数量正确（7 个）
      expect(allRiskyOps.length).toBe(7)

      // Hermes 侧 4 个
      const hermesOps = allRiskyOps.filter((op) => getExecutionDomain(op) === "hermes")
      expect(hermesOps.length).toBe(4)

      // OpenClaw 侧 3 个
      const openclawOps = allRiskyOps.filter((op) => getExecutionDomain(op) === "openclaw")
      expect(openclawOps.length).toBe(3)
    })
  })

  // ==========================================================
  // pending 审批列表查询
  // ==========================================================

  describe("pending 审批列表查询", () => {
    it("listPendingRuntimeApprovals 应只返回 pending 状态的审批请求", async () => {
      // 创建一个 pending 请求
      const pending = await requestRuntimeApproval(
        RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
        TEST_WS,
        TEST_USER,
        { targetLeaseId: "lease-list-test" },
      )

      // 创建并批准另一个请求
      const approved = await requestRuntimeApproval(
        RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
        TEST_WS,
        TEST_USER,
        { newQuota: 50 },
      )
      await resolveRuntimeApproval(approved.checkpointId, "approved", TEST_USER)

      // 查询 pending 列表
      const pendingList = listPendingRuntimeApprovals()
      const pendingIds = pendingList.map((r) => r.checkpointId)

      // pending 请求应在列表中
      expect(pendingIds).toContain(pending.checkpointId)
      // 已批准的请求不在列表中
      expect(pendingIds).not.toContain(approved.checkpointId)
    })
  })

  // ==========================================================
  // executor 异常处理（executor 抛出异常触发补偿）
  // ==========================================================

  describe("executor 异常触发补偿", () => {
    it("executor 抛出异常时应触发 compensator", async () => {
      const mockExecutor = vi.fn().mockRejectedValue(new Error("Runtime 崩溃"))
      const mockCompensator = vi.fn()

      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
        TEST_WS,
        TEST_USER,
        { targetLeaseId: "lease-crash" },
        mockExecutor,
        mockCompensator,
      )

      await resolveRuntimeApproval(request.checkpointId, "approved", TEST_USER)
      const execResult = await executeApprovedRuntimeAction(request.checkpointId)

      expect(execResult.success).toBe(false)
      expect(execResult.error).toContain("Runtime 崩溃")
      expect(mockCompensator).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================
  // M9 前置任务 B：默认 Executor Dispatcher（无显式 executor 时）
  // ==========================================================

  describe("默认 Executor Dispatcher（M9 接线）", () => {
    it("未传 executor 时：Hermes 操作应自动 dispatch 到默认 executor 并推进到 executed", async () => {
      // 不传 executor 也不传 compensator
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
        TEST_WS,
        TEST_USER,
        { runtimeId: "rt-default-h" },
      )
      expect(request.status).toBe("pending")

      await resolveRuntimeApproval(request.checkpointId, "approved", TEST_USER)

      const execResult = await executeApprovedRuntimeAction(request.checkpointId)
      expect(execResult.success).toBe(true)
      expect(execResult.result?.operationType).toBe(RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME)
      expect(execResult.result?.note).toContain("ORRIX Core 默认占位执行")
    })

    it("未传 executor 时：OpenClaw 操作应自动 dispatch 到默认 executor 并推进到 executed", async () => {
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
        TEST_WS,
        TEST_USER,
        { channel: "telegram" },
      )

      await resolveRuntimeApproval(request.checkpointId, "approved", TEST_USER)

      const execResult = await executeApprovedRuntimeAction(request.checkpointId)
      expect(execResult.success).toBe(true)
      expect(execResult.result?.operationType).toBe(RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL)
      expect(execResult.result?.note).toContain("ORRIX Edge 默认占位执行")
    })

    it("approved → executing → executed 状态机真实推进（DB 持久化验证）", async () => {
      const request = await requestRuntimeApproval(
        RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
        TEST_WS,
        TEST_USER,
        { newQuota: 200 },
      )

      // approved 后 DB 状态
      await resolveRuntimeApproval(request.checkpointId, "approved", TEST_USER)

      // 执行后 DB 状态机推进
      const execResult = await executeApprovedRuntimeAction(request.checkpointId)
      expect(execResult.success).toBe(true)

      // 验证 mock prisma.runtimeApprovalExecution.update 被以正确的状态序列调用
      // （approved → executing → executed）
      const updateCalls = (prisma.runtimeApprovalExecution.update as any).mock.calls
      const statusSequence = updateCalls.map(
        (c: any[]) => c[0]?.data?.executionStatus,
      )
      expect(statusSequence).toContain("approved")
      expect(statusSequence).toContain("executing")
      expect(statusSequence).toContain("executed")

      // executedAt / completedAt 至少在某次 update 调用中被设置
      const executedCall = updateCalls.find((c: any[]) => c[0]?.data?.executionStatus === "executing")
      const completedCall = updateCalls.find((c: any[]) => c[0]?.data?.executionStatus === "executed")
      expect(executedCall?.[0]?.data?.executedAt).toBeInstanceOf(Date)
      expect(completedCall?.[0]?.data?.completedAt).toBeInstanceOf(Date)
    })
  })
})
