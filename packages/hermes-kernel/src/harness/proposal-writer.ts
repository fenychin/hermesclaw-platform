import type { EvaluationResult } from './index'
import { ProposalTriggerReason } from '@hermesclaw/event-contracts'

/**
 * P0-I2 修复：审计写入 DI 函数类型。
 *
 * hermes-kernel 是独立包，不能直接 import `@/lib/server/audit`（违反三域边界）。
 * 通过 DI 注入 writeAudit 函数，由 apps/web 调用方传入 writeAuditLog。
 * 当未提供时降级到 prisma.auditLog.create（向后兼容，仅用于测试；
 * 生产调用方必须传入 writeAudit，否则审计字段不完整）。
 */
export type WriteAuditFn = (input: {
  workspaceId: string
  actor: string
  action: string
  targetType: string
  targetId: string
  detail: string
  riskLevel?: "low" | "medium" | "high" | "critical"
  triggeredBy?: "user" | "system"
  contextSnapshot?: Record<string, unknown>
}) => Promise<void>

export interface WriteProposalsParams {
  workspaceId: string
  results: EvaluationResult[]
  prisma: any
  triggeredBy?: string
  /** P0-I2 修复：审计写入 DI（生产调用方必须传入，测试可不传走降级） */
  writeAudit?: WriteAuditFn
}

export async function writeProposalsFromEvaluation(
  params: WriteProposalsParams,
): Promise<{ created: number; skipped: number }> {
  const { workspaceId, results, prisma, triggeredBy, writeAudit } = params
  let created = 0
  let skipped = 0

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

  for (const result of results) {
    const existing = await prisma.harnessProposal.findFirst({
      where: {
        workspaceId,
        proposalType: result.proposalType,
        signalSnapshot: { contains: result.signal.type },
        createdAt: { gte: sevenDaysAgo },
        status: { in: ['pending', 'draft'] },
      },
    })

    if (existing) {
      skipped++
      continue
    }

    const timestamp = Date.now().toString(36).toUpperCase()
    const seq = Math.random().toString(36).substring(2, 6).toUpperCase()
    await prisma.harnessProposal.create({
      data: {
        proposalId: `HEP-${timestamp}-${seq}`,
        title: `[${result.signal.type}] ${result.suggestion.slice(0, 60)}`,
        severity: result.severity,
        proposalType: result.proposalType,
        status: result.severity === 'critical' ? 'pending' : 'draft',
        signalSnapshot: JSON.stringify(result.signal),
        triggeredBy: triggeredBy ?? 'cron.evaluation',
        triggerReason: ProposalTriggerReason.CRON_EVALUATION,
        problemStatement: result.suggestion,
        proposedChange: { description: result.suggestion, targetComponent: result.proposalType, riskLevel: result.severity, automationLevel: 'L2' },
        estimatedImpact: `Affects ${result.signal.count} occurrences of ${result.signal.type}`,
        rollbackPlan: 'Revert to previous configuration',
        workspaceId,
      },
    })
    created++
  }

  // P0-I2 修复：优先使用 DI 注入的 writeAudit；降级路径仅用于测试向后兼容
  // P0-4 修复：targetType 与全代码库约定对齐（小写单数名词 "proposal"，
  // 详见 prisma/schema.prisma 与 event-contracts/src/audit-action.ts §401 契约）
  const auditDetail = JSON.stringify({ count: created })
  const auditAction = 'harness.proposals.auto_generated'
  if (writeAudit) {
    await writeAudit({
      workspaceId,
      actor: 'system',
      action: auditAction,
      targetType: 'proposal',
      targetId: workspaceId,
      detail: auditDetail,
      riskLevel: created > 0 ? 'medium' : 'low',
      triggeredBy: 'system',
      contextSnapshot: { created, skipped },
    }).catch(() => {
      // 审计写入失败不阻塞主流程
    })
  } else {
    // 降级路径：直接 prisma.auditLog.create（仅测试使用，生产调用方必须传入 writeAudit）
    await prisma.auditLog.create({
      data: {
        action: auditAction,
        actor: 'system',
        targetType: 'proposal',
        targetId: workspaceId,
        detail: auditDetail,
        workspaceId,
      },
    }).catch(() => {
      // 审计写入失败不阻塞主流程
    })
  }

  return { created, skipped }
}
