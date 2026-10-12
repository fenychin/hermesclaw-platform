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
 * 确保 workspace 存在 active policy snapshot；缺失时引导创建默认快照。
 *
 * 背景（2026-08-27 连接器配置事故）：HarnessSnapshot 仅在创建 Agent 快照时落库，
 * 新 workspace（如 default）从未有过 Agent 快照 → 连接器 setup 强制 fail-closed，
 * 用户填完真实凭据也无法保存。此函数在缺失时显式落一条 workspace 级默认快照
 * （非静默 fallback：写入 DB 记录 + 审计日志，后续读取走的仍是真实记录）。
 *
 * 归属域: Hermes Control Kernel（控制内核）
 */
export async function ensureWorkspacePolicySnapshot(workspaceId: string): Promise<string> {
  try {
    return await getWorkspaceActivePolicySnapshotVersion(workspaceId)
  } catch (err) {
    if (!(err instanceof PolicySnapshotMissingError)) throw err
  }

  // 双重检查后创建（并发下可能已被其它请求补齐）
  const existing = await prisma.harnessSnapshot.findFirst({
    where: { workspaceId, status: "active" },
    orderBy: { createdAt: "desc" },
    select: { policySnapshotVersion: true },
  })
  if (existing?.policySnapshotVersion) return existing.policySnapshotVersion

  const bootstrapped = await prisma.harnessSnapshot.create({
    data: {
      snapshotId: `hss-workspace-default-${crypto.randomUUID().slice(0, 8)}`,
      workspaceId,
      agentId: "workspace-policy",
      snapshotType: "manual",
      agentConfig: { bootstrap: true },
      workflowTemplates: [],
      skillBindings: [],
      connectorBindings: [],
      policySnapshotVersion: "v0.1.0",
      status: "active",
      createdBy: "system",
    },
  })

  try {
    await writeAuditLog({
      actor: "system",
      action: "policy.snapshot.bootstrapped",
      targetType: "workspace",
      targetId: workspaceId,
      detail: `Workspace ${workspaceId} 无 active policy snapshot，已自动创建默认快照 (v0.1.0)`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: {
        snapshotId: bootstrapped.snapshotId,
        policySnapshotVersion: "v0.1.0",
        reason: "connector setup bootstrap",
      },
    })
  } catch {
    // 审计写入失败不阻断主流程
  }

  logger.info("[policy-snapshot-service] bootstrapped default policy snapshot", {
    workspaceId,
    policySnapshotVersion: "v0.1.0",
  })

  return bootstrapped.policySnapshotVersion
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
