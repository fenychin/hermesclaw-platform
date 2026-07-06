/**
 * RuntimeApprovalPort 的 Prisma 实现（RP-06）。
 *
 * 实现 checkLeaseQuota：
 *   - 读取 WorkspaceSettings.maxConcurrentLeases（M12 加字段前使用环境变量默认值）
 *   - 统计当前活跃 lease 数，超出配额则创建 ApprovalCheckpoint
 *
 * @module hermes-runtime-pool-adapter
 */
import type { RuntimeApprovalPort } from "@hermesclaw/hermes-runtime-pool"
import type { RuntimeLeaseRequest } from "@hermesclaw/event-contracts"
import { prisma } from "@/lib/prisma"

/** 默认每 workspace 最大并发租约数（无 DB 字段时的 fallback） */
const DEFAULT_MAX_CONCURRENT_LEASES = parseInt(
  process.env["RUNTIME_POOL_MAX_CONCURRENT_LEASES"] ?? "5",
  10
)

// 注：ApprovalCheckpoint schema 中没有 requestedBy 字段。
// 请求人信息通过 triggerReason 字段承载（"Runtime 操作审批: X by Y"），
// 这是与 apps/web/src/lib/server/approval.ts 一致的标准做法。

export const runtimeApprovalPort: RuntimeApprovalPort = {
  async requestApproval(params) {
    const checkpoint = await prisma.approvalCheckpoint.create({
      data: {
        checkpointId: `acp-runtime-${Date.now()}`,
        workspaceId: params.workspaceId,
        decision: "pending",
        triggerReason: `Runtime 操作审批: ${params.operationType} by ${params.requestedBy}`,
        riskLevel: "medium",
        automationLevel: "L2", // 路径 B：仅修编译，approvalLevel 字段不在 schema，临时用 L2 占位
        actionSummary: `Runtime ${params.operationType} 需要审批`,
        inputSnapshot: JSON.stringify(params.payload) as any,
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h 时效
      },
    })
    return { checkpointId: checkpoint.checkpointId, status: "pending" }
  },

  async checkLeaseQuota(request: RuntimeLeaseRequest) {
    const workspaceId = request.workspaceId

    const activeCount = await prisma.runtimeLease.count({
      where: {
        workspaceId,
        status: { in: ["granted", "sticky"] },
        expiresAt: { gt: new Date() },
      },
    })

    if (activeCount >= DEFAULT_MAX_CONCURRENT_LEASES) {
      const checkpoint = await prisma.approvalCheckpoint.create({
        data: {
          checkpointId: `acp-runtime-${Date.now()}`,
          workspaceId,
          decision: "pending",
          triggerReason: `工作区 ${workspaceId} 并发租约数 ${activeCount} >= 配额 ${DEFAULT_MAX_CONCURRENT_LEASES}（system 触发，需审批）`,
          riskLevel: "medium",
          automationLevel: "L2",
          actionSummary: `Runtime 配额审批: 活跃 ${activeCount}/${DEFAULT_MAX_CONCURRENT_LEASES}`,
          inputSnapshot: JSON.stringify({
            capabilityKey: request.capabilityKey,
            leaseMode: request.leaseMode,
            activeCount,
            quota: DEFAULT_MAX_CONCURRENT_LEASES,
          }) as any,
          policySnapshotVersion: "1.0.0",
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      })

      return {
        needsApproval: true,
        checkpointId: checkpoint.checkpointId,
        reason: `工作区并发租约已达上限 (${activeCount}/${DEFAULT_MAX_CONCURRENT_LEASES})`,
      }
    }

    return { needsApproval: false }
  },
}
