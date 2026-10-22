import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { AppException } from "@/lib/server/exceptions"
import { recordContentFactoryAudit } from "./audit"

export const updateBriefInputSchema = z
  .object({
    creativeAngle: z.string().trim().min(1, "创意角度不能为空").max(200).optional(),
    hook: z.string().max(300).optional(),
    keyMessage: z.string().max(500).optional(),
    proof: z.string().max(500).optional(),
    cta: z.string().max(200).optional(),
    riskNotes: z.string().max(500).optional(),
    channelSpec: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "PATCH 必须至少提供一个待更新字段",
  })

export type UpdateBriefInput = z.infer<typeof updateBriefInputSchema>

export async function listBriefs(
  workspaceId: string,
  options: { campaignId?: string; status?: string } = {},
) {
  const where: Record<string, unknown> = { workspaceId }
  if (options.campaignId) where.campaignId = options.campaignId
  if (options.status) where.status = options.status
  return prisma.creativeBrief.findMany({
    where,
    orderBy: options.campaignId ? { briefNo: "asc" } : { createdAt: "desc" },
  })
}

export async function getBrief(workspaceId: string, id: string) {
  const row = await prisma.creativeBrief.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("BRIEF_NOT_FOUND", `CreativeBrief 不存在或无权访问：${id}`, 404)
  }
  return row
}

/**
 * 人工编辑草案（Prompt 3 执行正文第 4 条：人工编辑创意角度）。
 * 仅 draft 可编辑；approved/rejected 已裁决冻结、failed 为合规留痕，均不可改；
 * 所属 Campaign 已归档时一并冻结。
 */
export async function updateBrief(
  workspaceId: string,
  id: string,
  actorId: string,
  input: UpdateBriefInput,
) {
  const brief = await getBrief(workspaceId, id)

  if (brief.status !== "draft") {
    throw new AppException(
      "BRIEF_NOT_EDITABLE",
      `CreativeBrief 当前状态 ${brief.status} 不可编辑（仅 draft 可编辑）`,
      409,
    )
  }

  const campaign = await prisma.campaign.findFirst({
    where: { id: brief.campaignId, workspaceId },
  })
  if (!campaign) {
    throw new AppException("CAMPAIGN_NOT_FOUND", `所属 Campaign 不存在或无权访问：${brief.campaignId}`, 404)
  }
  if (campaign.status === "ARCHIVED") {
    throw new AppException("CAMPAIGN_ARCHIVED", `所属 Campaign 已归档，禁止编辑 Brief：${campaign.id}`, 409)
  }

  const data: Record<string, unknown> = { version: { increment: 1 } }
  if (input.creativeAngle !== undefined) data.creativeAngle = input.creativeAngle
  if (input.hook !== undefined) data.hook = input.hook
  if (input.keyMessage !== undefined) data.keyMessage = input.keyMessage
  if (input.proof !== undefined) data.proof = input.proof
  if (input.cta !== undefined) data.cta = input.cta
  if (input.riskNotes !== undefined) data.riskNotes = input.riskNotes
  if (input.channelSpec !== undefined) data.channelSpec = input.channelSpec

  const updated = await prisma.creativeBrief.update({ where: { id }, data })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: "growth.brief.update",
    entityType: "brief",
    entityId: id,
    keyInput: { briefId: id, campaignId: brief.campaignId, fields: Object.keys(data).filter((key) => key !== "version") },
    metadata: { fields: Object.keys(data).filter((key) => key !== "version") },
    riskLevel: "low",
    detail: `CreativeBrief 人工编辑：${Object.keys(data).filter((key) => key !== "version").join("、")}`,
  })

  return updated
}

/**
 * 审批裁决同步（注入 4：保留/驳回复用 ApprovalCheckpoint，targetKind=brief）。
 * 仅负责把裁决结果落到 Brief 状态（approved=保留 / rejected=驳回）并乐观递增；
 * 审批动作审计由 ApprovalCheckpoint decide 流（APPROVAL_GRANTED/REJECTED）写入，此处不重复。
 */
export async function applyBriefDecision(
  workspaceId: string,
  briefId: string,
  decision: "approved" | "rejected",
) {
  const brief = await getBrief(workspaceId, briefId)

  if (brief.status !== "draft") {
    if (brief.status === decision) {
      return brief
    }
    throw new AppException(
      "BRIEF_ALREADY_DECIDED",
      `CreativeBrief 已裁决为 ${brief.status}，不可重复裁决`,
      409,
    )
  }

  return prisma.creativeBrief.update({
    where: { id: briefId },
    data: { status: decision, version: { increment: 1 } },
  })
}
