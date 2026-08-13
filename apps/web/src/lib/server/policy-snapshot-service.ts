/**
 * Policy Snapshot Service — 策略快照版本统一读取服务
 *
 * P1-6 修复（AGENTS.md §3.3 必备字段）：
 * - 全链路唯一入口，从 HarnessSnapshot 表读取 workspace 当前 active policy 版本
 * - 禁止任何文件硬编码 "1.0.0" / "v1.0.0" / "latest" / "default" 作为静默 fallback
 * - 无 active policy 时 fail-closed，返回明确错误码 POLICY_SNAPSHOT_MISSING
 * - 读取失败时 fail-closed，返回明确错误码 POLICY_SNAPSHOT_READ_FAILED
 *
 * 归属域: Hermes Control Kernel（控制内核）
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

export class PolicySnapshotMissingError extends Error {
  constructor(public readonly workspaceId: string) {
    super(`No active policy snapshot found for workspace: ${workspaceId}`)
    this.name = "PolicySnapshotMissingError"
  }
}

export class PolicySnapshotReadFailedError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly cause: unknown
  ) {
    super(`Failed to read active policy snapshot for workspace: ${workspaceId}`)
    this.name = "PolicySnapshotReadFailedError"
  }
}

/**
 * 获取 workspace 当前 active policy snapshot version。
 *
 * 这是全链路唯一入口。所有需要 policySnapshotVersion 的 service 必须调用此函数，
 * 禁止使用硬编码默认值作为 fallback。
 *
 * @returns policySnapshotVersion 字符串（非 null）
 * @throws PolicySnapshotMissingError — workspace 无 active policy，调用方必须 fail-closed
 * @throws PolicySnapshotReadFailedError — 数据库读取失败，调用方必须 fail-closed
 */
export async function getWorkspaceActivePolicySnapshotVersion(
  workspaceId: string
): Promise<string> {
  if (!workspaceId) {
    throw new PolicySnapshotMissingError("(empty)")
  }

  let record: { policySnapshotVersion: string } | null
  try {
    record = await prisma.harnessSnapshot.findFirst({
      where: { workspaceId, status: "active" },
      orderBy: { createdAt: "desc" },
      select: { policySnapshotVersion: true },
    })
  } catch (err) {
    logger.error("[policy-snapshot-service] DB read failed", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })

    // 写审计：policy.snapshot.read_failed
    try {
      await writeAuditLog({
        actor: "system",
        action: "policy.snapshot.read_failed",
        targetType: "workspace",
        targetId: workspaceId,
        detail: `策略快照读取失败: ${err instanceof Error ? err.message : String(err)}`,
        riskLevel: "high",
        workspaceId,
        contextSnapshot: {
          errorCode: "POLICY_SNAPSHOT_READ_FAILED",
          error: err instanceof Error ? err.message : String(err),
        },
      })
    } catch {
      // 审计写入失败不掩盖原始错误
    }

    throw new PolicySnapshotReadFailedError(workspaceId, err)
  }

  if (!record || !record.policySnapshotVersion) {
    // 写审计：policy.snapshot.missing
    try {
      await writeAuditLog({
        actor: "system",
        action: "policy.snapshot.missing",
        targetType: "workspace",
        targetId: workspaceId,
        detail: `Workspace ${workspaceId} 无 active policy snapshot，fail-closed`,
        riskLevel: "high",
        workspaceId,
        contextSnapshot: {
          errorCode: "POLICY_SNAPSHOT_MISSING",
        },
      })
    } catch {
      // 审计写入失败不掩盖原始错误
    }

    throw new PolicySnapshotMissingError(workspaceId)
  }

  return record.policySnapshotVersion
}

/**
 * 安全获取 policySnapshotVersion（不抛错版本）。
 *
 * 仅用于非关键路径（如日志记录），不得用于 TaskEnvelope / WorkflowRun / ApprovalCheckpoint 构建。
 * 关键路径必须直接调用 getWorkspaceActivePolicySnapshotVersion 并处理错误。
 */
export async function tryGetWorkspaceActivePolicySnapshotVersion(
  workspaceId: string
): Promise<string | null> {
  try {
    return await getWorkspaceActivePolicySnapshotVersion(workspaceId)
  } catch {
    return null
  }
}
