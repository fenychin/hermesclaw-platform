/**
 * Growth Pack 外展服务（CC-4）——证据锚定草稿 + 审批门 + 压制检查 + 测试邮件发送
 *
 * 硬约束（ORRIX CC-4）：
 *   - 无有效 approval 不执行（approve-test-send 检查点 decision=approved 才发送）
 *   - 压制名单检查（ComplianceProfile.suppressionList 命中即拒绝）
 *   - Receipt 未到不显成功（sendTestEmail 必须返回 ActionReceipt）
 *   - 受控重试不扩大收件范围（同 idempotencyKey 幂等，不换收件人）
 *
 * 域：apps/web 集成层。邮件发送经 DI 注入（生产走自研 SMTP email-connector，测试 mock）。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { AuditAction, ApprovalTriggerReason, type ActionReceipt } from "@orrix/agent-os/event-contracts"
import { loadGrowthLogic } from "./pack-modules"

export interface TestEmailInput {
  to: string
  subject: string
  body: string
  workflowRunId: string
  idempotencyKey: string
}

export type EmailSender = (input: TestEmailInput) => Promise<ActionReceipt>

/** 生成并落库证据锚定草稿（AI 原文不可变） */
export async function generateAndStoreDraft(
  workspaceId: string,
  actor: string,
  prospectId: string,
  icpId: string,
  evidenceRefs: string[],
  sellingPoints: string[] = [],
) {
  const prospect = await prisma.prospect.findFirst({ where: { id: prospectId, workspaceId } })
  if (!prospect) throw new Error(`线索 ${prospectId} 不存在或跨租户`)
  const icp = await prisma.icpProfile.findFirst({ where: { id: icpId, workspaceId } })
  if (!icp) throw new Error(`ICP 画像 ${icpId} 不存在或跨租户`)

  const logic = await loadGrowthLogic()
  const draft = logic.generateOutreachDraft({
    companyName: prospect.companyName,
    contactName: prospect.contactName ?? undefined,
    icpName: icp.name,
    evidenceRefs,
    sellingPoints,
  })

  const stored = await prisma.outreachDraft.create({
    data: {
      id: `draft-${crypto.randomUUID()}`,
      workspaceId,
      prospectId,
      subject: draft.subject,
      body: draft.body,
      aiVersion: draft.body,
      evidenceRefs,
    },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "outreach-draft",
    targetId: stored.id,
    detail: `生成外展草稿（证据锚定 ${evidenceRefs.length} 条）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { prospectId, icpId, evidenceCount: evidenceRefs.length },
  })
  return stored
}

/** 人工编辑草稿 + 记录 diff（可审计版本） */
export async function editDraft(
  workspaceId: string,
  actor: string,
  draftId: string,
  humanEdited: string,
) {
  const existing = await prisma.outreachDraft.findFirst({ where: { id: draftId, workspaceId } })
  if (!existing) throw new Error(`草稿 ${draftId} 不存在或跨租户`)
  const logic = await loadGrowthLogic()
  const diff = logic.computeDraftDiff(existing.aiVersion, humanEdited)
  const updated = await prisma.outreachDraft.update({
    where: { id: draftId },
    data: { humanEdited, diff, body: humanEdited },
  })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "outreach-draft",
    targetId: draftId,
    detail: `人工编辑外展草稿（diff ${diff ? "已记录" : "无差异"}）`,
    riskLevel: "medium",
    workspaceId,
  })
  return updated
}

/** 创建 approve-test-send 审批检查点（二元） */
export async function requestTestSendApproval(
  workspaceId: string,
  actor: string,
  workflowRunId: string | null,
  taskId: string | null,
  draftId: string,
  expiresInHours = 24,
) {
  return createApprovalCheckpoint({
    workspaceId,
    taskId: taskId ?? undefined,
    workflowRunId: workflowRunId ?? undefined,
    triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
    riskLevel: "high",
    automationLevel: "L3",
    actionSummary: `approve-test-send：审批测试邮件发送（草稿 ${draftId}）`,
    inputSnapshot: { draftId },
    policySnapshotVersion: "v1",
    expiresAt: new Date(Date.now() + expiresInHours * 3600_000),
    creator: actor,
  })
}

/**
 * 发送测试邮件（受控）：
 *   1. 校验 approve-test-send 检查点已批准（无有效 approval 不执行）
 *   2. 压制名单检查（命中即拒绝）
 *   3. 派发邮件 → ActionReceipt
 */
export async function sendTestEmail(
  workspaceId: string,
  actor: string,
  input: {
    draftId: string
    approvalCheckpointId: string
    to: string
    workflowRunId: string
    idempotencyKey: string
  },
  sender: EmailSender,
) {
  // 1. 无有效 approval 不执行
  const checkpoint = await prisma.approvalCheckpoint.findFirst({
    where: { checkpointId: input.approvalCheckpointId, workspaceId },
  })
  if (!checkpoint || checkpoint.decision !== "approved") {
    throw new Error("无有效审批：approve-test-send 检查点未批准，禁止发送")
  }

  // 2. 压制名单检查
  const compliance = await prisma.complianceProfile.findFirst({ where: { workspaceId, active: true } })
  const suppressionList = (compliance?.suppressionList as string[] | undefined) ?? []
  const logic = await loadGrowthLogic()
  const suppression = logic.checkSuppression(input.to, suppressionList)
  if (suppression.suppressed) {
    throw new Error(suppression.reason ?? "收件人命中压制名单")
  }

  // 3. 派发（Receipt 未到不显成功 —— sender 必须返回 ActionReceipt）
  const draft = await prisma.outreachDraft.findFirst({ where: { id: input.draftId, workspaceId } })
  if (!draft) throw new Error(`草稿 ${input.draftId} 不存在或跨租户`)

  const receipt = await sender({
    to: input.to,
    subject: draft.subject,
    body: draft.humanEdited ?? draft.body,
    workflowRunId: input.workflowRunId,
    idempotencyKey: input.idempotencyKey,
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "test-email",
    targetId: input.draftId,
    detail: `测试邮件已发送（receiptId=${receipt.receiptId}, outcome=${receipt.outcome}）`,
    riskLevel: "high",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { receiptId: receipt.receiptId, outcome: receipt.outcome },
  })

  return receipt
}
