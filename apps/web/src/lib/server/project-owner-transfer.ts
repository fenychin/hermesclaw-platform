/**
 * 项目负责人（群主）转移 —— 审批服务（W2d，2026-10-29 空间项目职责重划）
 *
 * 流程（用户拍板：完整审批检查点）：
 *   现任 OWNER 发起 → ApprovalCheckpoint(triggerReason=project.owner.transfer, riskLevel=high)
 *   → 公司管理员（workspace ADMIN/OWNER）在审批中心裁决 → approved 后由 decide 路由钩子
 *   调用 executeOwnerTransfer 原子执行角色互换（原 OWNER→MEMBER、目标成员→OWNER）
 *   → 审计 project.member.role.changed（§6.2.1 #17 已注册动作）。
 *
 * 治理对照：群主唯一性由事务保证（先降级旧 OWNER 再升级目标，同一事务内完成）。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction, ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"
import crypto from "node:crypto"

export class ProjectOwnerTransferError extends Error {
  constructor(public readonly httpStatus: number, message: string) {
    super(message)
    this.name = "ProjectOwnerTransferError"
  }
}

export interface RequestOwnerTransferInput {
  projectId: string
  workspaceId: string
  /** 目标成员记录 ID（ProjectMember.id，必须是本项目的 USER 型成员） */
  targetMemberId: string
  /** 发起人（现任 OWNER） */
  requestedBy: string
}

export async function requestOwnerTransfer(input: RequestOwnerTransferInput) {
  const target = await prisma.projectMember.findFirst({
    where: { id: input.targetMemberId, projectId: input.projectId, workspaceId: input.workspaceId, memberType: "USER" },
    select: { id: true, userId: true, role: true, user: { select: { name: true, email: true } } },
  })
  if (!target) throw new ProjectOwnerTransferError(404, "目标成员不存在")
  if (target.role === "OWNER") throw new ProjectOwnerTransferError(400, "目标已是项目负责人")

  const project = await prisma.project.findFirst({
    where: { id: input.projectId, workspaceId: input.workspaceId, deletedAt: null },
    select: { name: true },
  })
  if (!project) throw new ProjectOwnerTransferError(404, "项目不存在")

  const { createApprovalCheckpoint } = await import("@/lib/server/approval")
  // 复盘修复（2026-10-29）：幂等键仅对 pending 检查点生效 —— 已裁决（rejected/expired）的
  // 旧件不得阻塞新的转移申请（createApprovalCheckpoint 的幂等查重不区分状态，命中即原样
  // 返回；若直接复用恒定 ID，一次驳回会导致该成员的转移被永久阻塞）。已裁决则换新 ID。
  const pendingCandidateId = transferCheckpointId(input.projectId, input.targetMemberId)
  const existingCp = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: pendingCandidateId },
    select: { decision: true },
  })
  const checkpointId =
    existingCp && existingCp.decision && existingCp.decision !== "pending"
      ? `acp-ownxf-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
      : pendingCandidateId
  const checkpoint = await createApprovalCheckpoint({
    checkpointId,
    workspaceId: input.workspaceId,
    triggerReason: ApprovalTriggerReason.PROJECT_OWNER_TRANSFER,
    riskLevel: "high",
    automationLevel: "L2",
    actionSummary: `项目负责人转移：项目「${project.name}」的负责人申请将群主转让给成员 ${target.user?.name || target.user?.email || target.userId}，需公司管理员审批`,
    inputSnapshot: {
      projectId: input.projectId,
      projectName: project.name,
      targetMemberId: target.id,
      targetUserId: target.userId,
      targetName: target.user?.name || target.user?.email || null,
      requestedBy: input.requestedBy,
      kind: "project_owner_transfer",
    },
    policySnapshotVersion: "1.0",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    requestedBy: input.requestedBy,
  })
  return { checkpointId: checkpoint.checkpointId }
}

export interface ExecuteOwnerTransferInput {
  checkpointId: string
  workspaceId: string
  decidedBy: string
  /** 决策者 workspace 角色（仅 ADMIN/OWNER 可执行；由 decide 路由传入） */
  deciderRole: string | null
}

/** 审批通过后的执行体：事务内角色互换 + 审计。失败抛错由调用方记录（不回滚审批状态） */
export async function executeOwnerTransfer(input: ExecuteOwnerTransferInput) {
  const role = (input.deciderRole ?? "").toUpperCase()
  if (role !== "ADMIN" && role !== "OWNER") {
    throw new ProjectOwnerTransferError(403, "项目负责人转移仅可由公司管理员（ADMIN/OWNER）审批执行")
  }
  const record = await prisma.approvalCheckpoint.findUnique({ where: { checkpointId: input.checkpointId } })
  if (!record) throw new ProjectOwnerTransferError(404, "审批检查点不存在")
  const raw = typeof record.inputSnapshot === "string" ? JSON.parse(record.inputSnapshot) : record.inputSnapshot
  const snap = (raw ?? {}) as { projectId?: string; targetMemberId?: string; targetUserId?: string; targetName?: string | null }
  if (!snap.projectId || !snap.targetMemberId) throw new ProjectOwnerTransferError(400, "审批快照缺失转移目标")

  const result = await prisma.$transaction(async (tx) => {
    // 群主唯一性：先降级现任 OWNER，再升级目标成员（同事务原子完成）
    await tx.projectMember.updateMany({
      where: { projectId: snap.projectId!, workspaceId: input.workspaceId, memberType: "USER", role: "OWNER" },
      data: { role: "MEMBER" },
    })
    const updated = await tx.projectMember.update({
      where: { id: snap.targetMemberId! },
      data: { role: "OWNER" },
      select: { id: true, userId: true, role: true },
    })
    return updated
  })

  await writeAuditLog({
    actor: input.decidedBy,
    action: AuditAction.PROJECT_MEMBER_ROLE_CHANGED,
    targetType: "project",
    targetId: snap.projectId!,
    detail: `负责人转移审批通过并执行：新负责人 ${snap.targetName ?? result.userId}（审批 ${input.checkpointId}）`,
    riskLevel: "high",
    workspaceId: input.workspaceId,
    contextSnapshot: { projectId: snap.projectId, targetMemberId: snap.targetMemberId, targetUserId: snap.targetUserId, checkpointId: input.checkpointId, kind: "project_owner_transfer" },
  }).catch((err) => {
    logger.error("[owner-transfer] 审计写入失败", { checkpointId: input.checkpointId, error: err instanceof Error ? err.message : String(err) })
  })
  return result
}

/** 幂等键：同一目标成员的同一次待审批转移不重复创建 */
export function transferCheckpointId(projectId: string, targetMemberId: string): string {
  return `acp-ownxf-${crypto.createHash("sha1").update(`${projectId}:${targetMemberId}`).digest("hex").slice(0, 16)}`
}
