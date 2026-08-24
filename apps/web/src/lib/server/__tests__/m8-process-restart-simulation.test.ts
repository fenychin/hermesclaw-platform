/**
 * M8 前置任务测试：进程重启模拟
 *
 * 验证 Runtime 审批的持久化保障：
 * - 清空内存态 Map 后，getRuntimeApprovalRequest() 仍能从 DB 重建完整状态
 * - 包括 pending / approved / executing / executed / failed 这些执行阶段状态
 * - listRuntimeApprovalsByWorkspace 不依赖内存态
 *
 * 这是 M8 前端可以安全依赖 approvalStatus 查询结果跨请求保持一致的关键保障。
 */

import { describe, it, expect, beforeEach } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import {
  RuntimeRiskyOperation,
  requestRuntimeApproval,
  resolveRuntimeApproval,
  executeApprovedRuntimeAction,
  getRuntimeApprovalRequest,
  listRuntimeApprovalsByWorkspace,
} from "@/lib/server/runtime-approval-binding"

const TEST_WS = "ws-m8-restart-sim"

// ============================================================
// 辅助函数
// ============================================================

/**
 * 模拟进程重启：清空内存态注册表
 *
 * 这是测试进程重启场景的关键操作——通过删除模块内部 Map 来模拟重启。
 * 由于 Map 是模块私有变量，我们用 vi.resetModules 重新加载模块实现"清空"。
 */
async function simulateProcessRestart(): Promise<void> {
  vi.resetModules()
  // 等待模块重新加载
  await Promise.resolve()
}

let runtimeApprovalBinding: typeof import("@/lib/server/runtime-approval-binding")

async function loadFreshBinding() {
  return await import("@/lib/server/runtime-approval-binding")
}

// ============================================================
// 测试套件
// ============================================================

describe("M8 前置任务 — 进程重启模拟", () => {
  beforeEach(async () => {
    runtimeApprovalBinding = await loadFreshBinding()

    // 清理测试 workspace 的所有 Runtime 审批相关记录
    const executions = await prisma.runtimeApprovalExecution.findMany({
      where: { workspaceId: TEST_WS },
      select: { checkpointId: true },
    })
    for (const e of executions) {
      await prisma.runtimeApprovalExecution.delete({
        where: { checkpointId: e.checkpointId },
      }).catch(() => {})
      await prisma.approvalCheckpoint.delete({
        where: { checkpointId: e.checkpointId },
      }).catch(() => {})
    }

    await prisma.workspace.upsert({
      where: { id: TEST_WS },
      create: { id: TEST_WS, name: TEST_WS },
      update: {},
    })
  })

  // ==========================================================
  // 场景 1：审批刚创建，进程重启 → 仍能从 DB 拿到 pending 状态
  // ==========================================================
  it("场景1: pending 状态跨进程重启重建", async () => {
    // 1. 在第一次"进程"中创建审批
    const fresh = await loadFreshBinding()
    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
      TEST_WS,
      "user-001",
      { targetLeaseId: "lease-restart-001" },
    )
    expect(request.status).toBe("pending")

    // 2. 模拟进程重启（清空内存态）
    await simulateProcessRestart()

    // 3. 在新"进程"中查询 → 应仍能从 DB 拿到完整的 pending 状态
    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("pending")
    expect(recovered!.operationType).toBe(RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE)
    expect(recovered!.domain).toBe("hermes")
    expect(recovered!.workspaceId).toBe(TEST_WS)
    expect(recovered!.requestedBy).toBe("user-001")
    expect(recovered!.source).toBe("db") // 明确标识来源是 DB
    expect(recovered!.payload).toEqual({ targetLeaseId: "lease-restart-001" })
  })

  // ==========================================================
  // 场景 2：审批通过 → 进程重启 → 仍能从 DB 拿到 approved 状态
  // ==========================================================
  it("场景2: approved 状态跨进程重启重建", async () => {
    // 1. 创建审批
    const fresh = await loadFreshBinding()
    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      TEST_WS,
      "user-002",
      { runtimeId: "rt-restart-002" },
    )

    // 2. 审批通过
    await fresh.resolveRuntimeApproval(request.checkpointId, "approved", "admin-002")

    // 3. 进程重启
    await simulateProcessRestart()

    // 4. 新进程查询
    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("approved")
    expect(recovered!.decidedBy).toBe("admin-002")
    expect(recovered!.source).toBe("db")
  })

  // ==========================================================
  // 场景 3：审批通过 + 执行成功 → 进程重启 → 仍能从 DB 拿到 executed 状态
  // ==========================================================
  it("场景3: executed 状态跨进程重启重建（含 executionResult）", async () => {
    // 1. 创建审批 + 注册执行器
    const fresh = await loadFreshBinding()
    const mockExecutor = vi.fn().mockResolvedValue({
      success: true,
      result: { terminated: true, runtimeId: "rt-restart-003" },
    })
    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      TEST_WS,
      "user-003",
      { runtimeId: "rt-restart-003" },
      mockExecutor,
    )

    // 2. 审批通过 + 执行
    await fresh.resolveRuntimeApproval(request.checkpointId, "approved", "admin-003")
    await fresh.executeApprovedRuntimeAction(request.checkpointId)

    expect(mockExecutor).toHaveBeenCalledTimes(1)

    // 3. 进程重启
    await simulateProcessRestart()

    // 4. 新进程查询 → 应能恢复 executed 状态和结果
    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("executed")
    expect(recovered!.executionResult).toEqual({ terminated: true, runtimeId: "rt-restart-003" })
    expect(recovered!.source).toBe("db")
  })

  // ==========================================================
  // 场景 4：审批通过 + 执行失败 → 进程重启 → 仍能从 DB 拿到 failed 状态
  // ==========================================================
  it("场景4: failed 状态跨进程重启重建（含 executionError）", async () => {
    const fresh = await loadFreshBinding()
    const mockExecutor = vi.fn().mockResolvedValue({
      success: false,
      error: "Runtime 进程无响应",
    })
    const mockCompensator = vi.fn()
    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      TEST_WS,
      "user-004",
      { runtimeId: "rt-restart-004" },
      mockExecutor,
      mockCompensator,
    )

    await fresh.resolveRuntimeApproval(request.checkpointId, "approved", "admin-004")
    await fresh.executeApprovedRuntimeAction(request.checkpointId)

    expect(mockCompensator).toHaveBeenCalledTimes(1)

    // 进程重启
    await simulateProcessRestart()

    // 新进程查询
    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("failed")
    expect(recovered!.executionError).toBe("Runtime 进程无响应")
    expect(recovered!.source).toBe("db")
  })

  // ==========================================================
  // 场景 5：补偿失败 → 进程重启 → 仍能从 DB 拿到 compensationStatus=failed
  // ==========================================================
  it("场景5: 补偿失败状态跨进程重启重建", async () => {
    const fresh = await loadFreshBinding()
    const mockExecutor = vi.fn().mockResolvedValue({
      success: false,
      error: "执行失败",
    })
    const mockCompensator = vi.fn().mockRejectedValue(new Error("补偿也失败"))

    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      TEST_WS,
      "user-005",
      { runtimeId: "rt-restart-005" },
      mockExecutor,
      mockCompensator,
    )

    await fresh.resolveRuntimeApproval(request.checkpointId, "approved", "admin-005")
    await fresh.executeApprovedRuntimeAction(request.checkpointId)

    // 进程重启
    await simulateProcessRestart()

    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("failed")
    expect(recovered!.executionError).toBe("执行失败")
    expect(recovered!.compensationStatus).toBe("failed")
    expect(recovered!.compensationError).toBe("补偿也失败")
    expect(recovered!.source).toBe("db")
  })

  // ==========================================================
  // 场景 6：审批拒绝 → 进程重启 → 仍能从 DB 拿到 rejected 状态
  // ==========================================================
  it("场景6: rejected 状态跨进程重启重建", async () => {
    const fresh = await loadFreshBinding()
    const request = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.GLOBAL_QUOTA_INCREASE,
      TEST_WS,
      "user-006",
      { newQuota: 100 },
    )
    await fresh.resolveRuntimeApproval(request.checkpointId, "rejected", "admin-006", "配额超标")

    await simulateProcessRestart()

    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(request.checkpointId)

    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("rejected")
    expect(recovered!.source).toBe("db")
  })

  // ==========================================================
  // 场景 7：listRuntimeApprovalsByWorkspace 不依赖内存态
  // ==========================================================
  it("场景7: listRuntimeApprovalsByWorkspace 跨进程重启仍能返回完整列表", async () => {
    const fresh = await loadFreshBinding()

    // 创建 3 个不同状态的审批
    const r1 = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE,
      TEST_WS,
      "user-007a",
      { targetLeaseId: "lease-list-1" },
    )
    const r2 = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.MANUAL_TERMINATE_HEALTHY_RUNTIME,
      TEST_WS,
      "user-007b",
      { runtimeId: "rt-list-2" },
      vi.fn().mockResolvedValue({ success: true, result: { ok: true } }),
    )
    const r3 = await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
      TEST_WS,
      "user-007c",
      { channel: "telegram" },
    )

    // 推进 r2 到 executed
    await fresh.resolveRuntimeApproval(r2.checkpointId, "approved", "admin-007")
    await fresh.executeApprovedRuntimeAction(r2.checkpointId)

    // 进程重启
    await simulateProcessRestart()

    // 新进程查询列表
    const newBinding = await loadFreshBinding()
    const list = await newBinding.listRuntimeApprovalsByWorkspace(TEST_WS, {
      pageSize: 50,
    })

    expect(list.total).toBeGreaterThanOrEqual(3)
    const ids = list.requests.map((r) => r.checkpointId)
    expect(ids).toContain(r1.checkpointId)
    expect(ids).toContain(r2.checkpointId)
    expect(ids).toContain(r3.checkpointId)

    // 验证 r2 的状态在重启后仍正确为 executed
    const r2Recovered = list.requests.find((r) => r.checkpointId === r2.checkpointId)
    expect(r2Recovered?.status).toBe("executed")
    expect(r2Recovered?.source).toBe("db")
  })

  // ==========================================================
  // 场景 8：domain 过滤（OpenClaw vs Hermes 区分）
  // ==========================================================
  it("场景8: listRuntimeApprovalsByWorkspace 支持按 domain 过滤", async () => {
    const fresh = await loadFreshBinding()

    await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.FORCE_PREEMPT_EXCLUSIVE_LEASE, // hermes
      TEST_WS,
      "user-008a",
      { targetLeaseId: "lease-domain-1" },
    )
    await fresh.requestRuntimeApproval(
      RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL, // openclaw
      TEST_WS,
      "user-008b",
      { channel: "whatsapp" },
    )

    await simulateProcessRestart()

    const newBinding = await loadFreshBinding()

    // 只查询 hermes
    const hermesList = await newBinding.listRuntimeApprovalsByWorkspace(TEST_WS, {
      domain: "hermes",
      pageSize: 50,
    })
    expect(hermesList.requests.every((r) => r.domain === "hermes")).toBe(true)

    // 只查询 openclaw
    const openclawList = await newBinding.listRuntimeApprovalsByWorkspace(TEST_WS, {
      domain: "openclaw",
      pageSize: 50,
    })
    expect(openclawList.requests.every((r) => r.domain === "openclaw")).toBe(true)
  })

  // ==========================================================
  // 场景 9：inputSnapshot 缺失部分字段时的向前兼容
  // ==========================================================
  it("场景9: 旧数据（inputSnapshot 缺失 operationType 字段）仍能安全查询", async () => {
    // 模拟 M7 之前的数据：直接创建 ApprovalCheckpoint 但 inputSnapshot 不含 operationType
    const legacyCheckpointId = `m8-legacy-${Date.now()}`
    await prisma.approvalCheckpoint.create({
      data: {
        checkpointId: legacyCheckpointId,
        workspaceId: TEST_WS,
        decision: "pending",
        triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
        riskLevel: "high",
        automationLevel: "L3",
        actionSummary: "Legacy approval without operationType in snapshot",
        inputSnapshot: {} as any, // 空快照
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + 86400000),
      },
    })
    // 也创建对应的 RuntimeApprovalExecution（让 getRuntimeApprovalRequest 走"有 Execution"路径）
    await prisma.runtimeApprovalExecution.create({
      data: {
        checkpointId: legacyCheckpointId,
        workspaceId: TEST_WS,
        executionStatus: "pending",
      },
    })

    // 此测试只是确认代码不会崩溃（即使是异常数据）
    const newBinding = await loadFreshBinding()
    const recovered = await newBinding.getRuntimeApprovalRequest(legacyCheckpointId)

    // 应能恢复：operationType 默认 "unknown"，domain 默认 "hermes"，但不应崩溃
    expect(recovered).not.toBeNull()
    expect(recovered!.status).toBe("pending")
    expect(recovered!.source).toBe("db")
  })
})