/**
 * Growth Pack 线索服务（CC-3）——线索导入（去重+字段最小化+来源证据）+ 可解释评分 + 审批检查点
 *
 * 域：apps/web 集成层（复用 Prisma + writeAuditLog + createApprovalCheckpoint；
 *     纯逻辑去重/评分/校验在 SDK growth-logic.ts）
 *
 * 硬约束：
 *   - 仅接受已批准 source（禁止爬虫与批量加好友）
 *   - MVP 上限 20 条 / 次
 *   - 去重 + 字段最小化 + 来源证据
 *   - 可解释评分（分数/理由/风险标签/证据/模型版本）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { AuditAction, ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { loadGrowthLogic } from "./pack-modules"
import type { ProspectImportInput } from "./pack-contract-types"

export interface ImportProspectsResult {
  imported: number
  duplicates: string[]
}

export async function importProspects(
  workspaceId: string,
  actor: string,
  input: ProspectImportInput,
): Promise<ImportProspectsResult> {
  // 1. 校验（source 已批准 / 证据 / ≤20）
  const logic = await loadGrowthLogic()
  const validation = logic.validateProspectImport(input)
  if (!validation.ok) {
    throw new Error(validation.error)
  }

  // 2. 现有线索去重键
  const existing = await prisma.prospect.findMany({
    where: { workspaceId },
    select: { companyName: true, country: true },
  })
  const existingKeys = new Set(existing.map((p) => `${p.companyName.trim().toLowerCase()}::${(p.country ?? "").toUpperCase()}`))

  // 3. 去重
  const { unique, duplicates } = logic.dedupeProspects(input.prospects, existingKeys)

  // 4. 字段最小化 + 来源证据落库
  if (unique.length > 0) {
    await prisma.prospect.createMany({
      data: unique.map((p: ProspectImportInput["prospects"][number]) => {
        const m = logic.minimizeProspectFields(p) as {
          companyName: string
          country?: string
          source: string
          sourceEvidenceRefs?: string[]
        }
        return {
          id: `prospect-${crypto.randomUUID()}`,
          workspaceId,
          companyName: m.companyName,
          country: m.country ?? null,
          contactEmail: (m as { contactEmail?: string }).contactEmail ?? null,
          contactName: (m as { contactName?: string }).contactName ?? null,
          source: m.source,
          sourceEvidence: [...(m.sourceEvidenceRefs ?? []), ...input.evidenceRefs],
          status: "pending",
        }
      }),
    })
  }

  // 5. 审计
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_IMPORT,
    targetType: "prospect",
    targetId: input.source,
    detail: `导入线索 ${unique.length} 条（去重 ${duplicates.length} 条），来源 ${input.source}`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { imported: unique.length, duplicates: duplicates.length, source: input.source },
  })

  return { imported: unique.length, duplicates }
}

export interface ScoreProspectsResult {
  scored: number
  assessments: Array<{ prospectId: string; score: number; riskTags: string[] }>
}

export async function scoreProspects(
  workspaceId: string,
  actor: string,
  icpId: string,
  prospectIds: string[],
  modelVersion: string,
): Promise<ScoreProspectsResult> {
  const icp = await prisma.icpProfile.findFirst({ where: { id: icpId, workspaceId } })
  if (!icp) throw new Error(`ICP 画像 ${icpId} 不存在或跨租户`)

  const prospects = await prisma.prospect.findMany({
    where: { workspaceId, id: { in: prospectIds } },
  })
  if (prospects.length === 0) return { scored: 0, assessments: [] }

  const assessments: Array<{ prospectId: string; score: number; riskTags: string[] }> = []
  const logic = await loadGrowthLogic()
  for (const p of prospects) {
    const result = logic.scoreAgainstIcp(
      {
        companyName: p.companyName,
        country: p.country ?? undefined,
        source: p.source,
        sourceEvidenceRefs: Array.isArray(p.sourceEvidence) ? p.sourceEvidence.filter((x): x is string => typeof x === "string") : [],
      },
      { icp: { countries: icp.countries as string[], jobTitles: icp.jobTitles as string[] }, modelVersion },
    )

    await prisma.prospectAssessment.create({
      data: {
        id: `pa-${crypto.randomUUID()}`,
        workspaceId,
        prospectId: p.id,
        score: result.score,
        reasoning: result.reasoning,
        riskTags: result.riskTags,
        evidenceRefs: result.evidenceRefs,
        modelVersion: result.modelVersion,
      },
    })
    await prisma.prospect.update({ where: { id: p.id }, data: { score: result.score } })
    assessments.push({ prospectId: p.id, score: result.score, riskTags: result.riskTags })
  }

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "prospect-assessment",
    targetId: icpId,
    detail: `对 ${prospects.length} 条线索完成可解释评分（模型 ${modelVersion}）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { scored: prospects.length, modelVersion },
  })

  return { scored: prospects.length, assessments }
}

/**
 * 创建 approve-prospect-list 审批检查点（二元，复用 createApprovalCheckpoint）
 */
export async function requestProspectListApproval(
  workspaceId: string,
  actor: string,
  workflowRunId: string | null,
  taskId: string | null,
  prospectIds: string[],
  expiresInHours = 24,
) {
  return createApprovalCheckpoint({
    workspaceId,
    taskId: taskId ?? undefined,
    workflowRunId: workflowRunId ?? undefined,
    triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
    riskLevel: "high",
    automationLevel: "L3",
    actionSummary: `approve-prospect-list：审批 ${prospectIds.length} 条线索清单`,
    inputSnapshot: { prospectIds },
    policySnapshotVersion: "v1",
    expiresAt: new Date(Date.now() + expiresInHours * 3600_000),
    creator: actor,
  })
}
