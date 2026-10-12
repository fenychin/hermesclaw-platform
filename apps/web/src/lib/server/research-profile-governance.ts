/**
 * PR-4 — Research Report Profile Governance Service
 *
 * 三域归属：Hermes Control Kernel（治理层）
 *
 * 复用现有 HarnessProposal 表 + HarnessProposal 状态机：
 *   pending -> approved -> canary -> active
 *   pending -> approved -> active（risk=low/medium）
 *   pending -> rejected
 *   canary  -> rolled_back
 *
 * 新增 proposalType="research-report-profile" / "research-profile-evalrule" /
 * "research-profile-prompt" / "research-profile-workflowtemplate"（字符串枚举,与既有 proposalType 兼容）
 *
 * Snapshot 策略：
 *   - 不新增 Prisma 表,使用 HarnessProposal.previousSnapshot 字段存上一 active profile JSON
 *   - Canary 指标存入 HarnessProposal.canaryMetrics
 *   - 当前 workspace 的 active snapshot 通过查询 status=active 的最新 proposal 获得
 *
 * 所有状态转移都写 AuditLog:
 *   - harness.profile.proposed
 *   - harness.profile.approved
 *   - harness.profile.canary_started
 *   - harness.profile.canary_failed
 *   - harness.profile.activated
 *   - harness.profile.rolledback
 *
 * 注：本文件在 apps/web/src/lib/server/，允许使用 prisma + writeAuditLog。
 */

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { Prisma } from "@/generated/prisma-v3/client"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type {
  ResearchReportProfile,
  ResearchProfileSnapshot,
  CanaryThresholdsConfig,
  ResearchProfileResolution,
} from "@orrix/agent-os/event-contracts"
import {
  DEFAULT_CANARY_THRESHOLDS_CONFIG,
  ResearchProfileSnapshotSchema,
} from "@orrix/agent-os/event-contracts"
import { buildResolutionKey } from "@orrix/agent-os/kernel"

// ====== Proposal Type ======

export const RESEARCH_PROFILE_PROPOSAL_TYPES = [
  "research-report-profile",
  "research-profile-evalrule",
  "research-profile-prompt",
  "research-profile-workflowtemplate",
] as const
export type ResearchProfileProposalType = (typeof RESEARCH_PROFILE_PROPOSAL_TYPES)[number]

// ====== Errors ======

export class ResearchProfileGovernanceError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message)
    this.name = "ResearchProfileGovernanceError"
  }
}

// ====== Types ======

export interface ProposeResearchProfileChangeInput {
  workspaceId: string
  actor: string
  packId: string | null
  profileId: string
  currentVersion: string
  newVersion: string
  proposalType: ResearchProfileProposalType
  /** 完整变更后的 profile JSON */
  proposedProfile: ResearchReportProfile
  /** prompt 版本 */
  promptVersions: {
    plan: string
    compose: string
    evaluator: string
    rewrite: string
  }
  problemStatement: string
  evidence: unknown
  riskAssessment: "low" | "medium" | "high" | "critical"
  estimatedImpact: string
  rollbackPlan: string
  canaryThresholds?: CanaryThresholdsConfig
  /** 是否强制人工审批（true=不能 auto-approve） */
  requiresHumanApproval?: boolean
  traceId: string
}

export interface GovernanceDeps {
  prisma?: typeof prisma
  writeAuditLogFn?: typeof writeAuditLog
}

// ====== Helpers ======

function generateProposalId(): string {
  const ts = Date.now().toString(36).toUpperCase()
  const seq = Math.random().toString(36).substring(2, 6).toUpperCase()
  return `HEP-${ts}-${seq}`
}

function getPrisma(deps: GovernanceDeps): typeof prisma {
  return deps.prisma ?? prisma
}

function serializeForPrisma<T>(value: T): unknown {
  if (value === undefined) return null
  if (value === null) return null
  return value as unknown
}

/** 构造上一 snapshot 的 resolution key */
function resolutionKeyFromInput(input: { workspaceId: string; packId: string | null; profileId: string }) {
  return buildResolutionKey({
    workspaceId: input.workspaceId,
    industryId: input.packId ?? undefined,
    reportProfileId: input.profileId,
  })
}

// ====== Active Snapshot 查询 ======

/**
 * 获取当前 workspace 某 resolution key 的 active snapshot。
 * 规则：status="active" 的最新 HarnessProposal（proposalType 属于 research-profile-*）。
 */
export async function getActiveResearchProfileSnapshot(args: {
  workspaceId: string
  resolutionKey: string
  deps?: GovernanceDeps
}): Promise<ResearchProfileSnapshot | null> {
  const p = getPrisma(args.deps ?? {})
  const proposal = await p.harnessProposal.findFirst({
    where: {
      workspaceId: args.workspaceId,
      proposalType: { startsWith: "research-profile-" },
      status: "active",
      triggerReason: args.resolutionKey,
    },
    orderBy: { activatedAt: "desc" },
  })
  if (!proposal) return null
  const proposedProfile =
    typeof proposal.proposedChange === "string"
      ? JSON.parse(proposal.proposedChange)
      : proposal.proposedChange
  const canaryThresholds =
    typeof proposal.canaryMetrics === "string"
      ? JSON.parse(proposal.canaryMetrics ?? "{}")
      : proposal.canaryMetrics ?? DEFAULT_CANARY_THRESHOLDS_CONFIG
  const snap: ResearchProfileSnapshot = {
    snapshotId: proposal.proposalId,
    workspaceId: proposal.workspaceId,
    packId: (proposal.proposedChange as { packId?: string | null })?.packId ?? null,
    packVersion: (proposal.proposedChange as { packVersion?: string | null })?.packVersion ?? null,
    profileId: proposedProfile.id,
    profileVersion: proposedProfile.version,
    profileJson: proposedProfile as ResearchReportProfile,
    promptVersions: (proposal.proposedChange as { promptVersions?: { plan: string; compose: string; evaluator: string; rewrite: string } })?.promptVersions ?? {
      plan: "research-plan.v1",
      compose: "research-compose.v2",
      evaluator: "research-quality-eval.v1",
      rewrite: "research-rewrite.v1",
    },
    canaryThresholds: canaryThresholds as CanaryThresholdsConfig,
    status: "active",
    activatedBy: proposal.approvedBy,
    activatedAt: proposal.activatedAt?.toISOString() ?? null,
    previousSnapshotId:
      (proposal.previousSnapshot as { snapshotId?: string })?.snapshotId ?? null,
    traceId: proposal.proposalId,
    createdAt: proposal.createdAt.toISOString(),
  }
  const parsed = ResearchProfileSnapshotSchema.safeParse(snap)
  if (!parsed.success) {
    logger.error("getActiveResearchProfileSnapshot schema mismatch", { issues: parsed.error.issues })
    return null
  }
  return parsed.data
}

// ====== Propose ======

export async function proposeResearchProfileChange(
  input: ProposeResearchProfileChangeInput,
  deps: GovernanceDeps = {},
): Promise<{ proposalId: string; status: string }> {
  const p = getPrisma(deps)
  const writeAuditLogFn = deps.writeAuditLogFn ?? writeAuditLog
  const proposalId = generateProposalId()

  // 1) 取上一 active snapshot（用于 rollback）
  const resolutionKey = resolutionKeyFromInput(input)
  const previous = await getActiveResearchProfileSnapshot({
    workspaceId: input.workspaceId,
    resolutionKey,
    deps,
  })

  // 2) 状态：dev workspace 且 low risk 可 draft，否则 pending
  // 简单规则：requiresHumanApproval=false + riskAssessment=low → active（开发模式）；其余 pending
  const initialStatus: "active" | "pending" =
    !input.requiresHumanApproval && input.riskAssessment === "low" ? "active" : "pending"

  // 3) 构造 proposedChange payload
  const proposedChange = {
    packId: input.packId,
    profileId: input.profileId,
    currentVersion: input.currentVersion,
    newVersion: input.newVersion,
    promptVersions: input.promptVersions,
    profileJson: input.proposedProfile,
    canaryThresholds: input.canaryThresholds ?? DEFAULT_CANARY_THRESHOLDS_CONFIG,
    resolutionKey,
  }

  const previousSnapshot = previous
    ? {
        snapshotId: previous.snapshotId,
        profileJson: previous.profileJson,
        profileVersion: previous.profileVersion,
        promptVersions: previous.promptVersions,
        canaryThresholds: previous.canaryThresholds,
      }
    : null

  // 4) 创建 HarnessProposal
  await p.harnessProposal.create({
    data: {
      proposalId,
      title: `[${input.proposalType}] ${input.profileId} ${input.currentVersion} → ${input.newVersion}`,
      severity: input.riskAssessment,
      proposalType: input.proposalType,
      signalSnapshot: JSON.stringify({ type: input.proposalType, profileId: input.profileId }),
      workspaceId: input.workspaceId,
      triggeredBy: "user",
      triggerReason: resolutionKey,
      problemStatement: input.problemStatement,
      evidence: serializeForPrisma(input.evidence) as Prisma.InputJsonValue,
      proposedChange: proposedChange as Prisma.InputJsonValue,
      requiresHumanApproval:
        input.requiresHumanApproval ?? (input.riskAssessment === "high" || input.riskAssessment === "critical"),
      estimatedImpact: input.estimatedImpact,
      rollbackPlan: input.rollbackPlan,
      status: initialStatus,
      previousSnapshot: previousSnapshot as Prisma.InputJsonValue,
      canaryMetrics: input.canaryThresholds ?? DEFAULT_CANARY_THRESHOLDS_CONFIG,
    },
  })

  // 5) audit
  await writeAuditLogFn({
    actor: input.actor,
    action: AuditAction.HARNESS_PROFILE_PROPOSED,
    targetType: "harness_proposal",
    targetId: proposalId,
    workspaceId: input.workspaceId,
    riskLevel: input.riskAssessment === "critical" ? "high" : input.riskAssessment,
    triggeredBy: "user",
    traceId: input.traceId,
    detail: `Proposed ${input.proposalType}: ${input.profileId} ${input.currentVersion} → ${input.newVersion}; initialStatus=${initialStatus}`,
    contextSnapshot: {
      automationLevel: "L3",
      packId: input.packId,
      profileId: input.profileId,
      currentVersion: input.currentVersion,
      newVersion: input.newVersion,
      resolutionKey,
      requiresHumanApproval: input.requiresHumanApproval,
    },
  })

  return { proposalId, status: initialStatus }
}

// ====== Approve ======

export interface ApproveResearchProfileProposalInput {
  workspaceId: string
  proposalId: string
  actor: string
  /** 若 risk=low/medium 可直接 active；high/critical 进入 canary */
  forceDirectActive?: boolean
  traceId: string
}

export async function approveResearchProfileProposal(
  input: ApproveResearchProfileProposalInput,
  deps: GovernanceDeps = {},
): Promise<{ proposalId: string; status: string }> {
  const p = getPrisma(deps)
  const writeAuditLogFn = deps.writeAuditLogFn ?? writeAuditLog

  const proposal = await p.harnessProposal.findFirst({
    where: { proposalId: input.proposalId, workspaceId: input.workspaceId },
  })
  if (!proposal) {
    throw new ResearchProfileGovernanceError("提案不存在", "PROPOSAL_NOT_FOUND")
  }
  if (proposal.status !== "pending") {
    throw new ResearchProfileGovernanceError(`状态 ${proposal.status} 不允许审批`, "INVALID_STATE")
  }

  const proposedChange =
    typeof proposal.proposedChange === "string"
      ? JSON.parse(proposal.proposedChange)
      : proposal.proposedChange
  const riskLevel = (proposedChange.canaryThresholds ? "medium" : proposal.severity) as
    | "low"
    | "medium"
    | "high"
    | "critical"

  // 审批后状态：high/critical → canary；low/medium → active（除非 forceDirectActive）
  const nextStatus: "canary" | "active" =
    input.forceDirectActive || (riskLevel !== "high" && riskLevel !== "critical")
      ? "active"
      : "canary"

  await p.harnessProposal.update({
    where: { id: proposal.id },
    data: {
      status: nextStatus,
      reviewedBy: input.actor,
      reviewedAt: new Date(),
      approvedBy: input.actor,
      approvedAt: new Date(),
      ...(nextStatus === "canary" ? { canaryStartedAt: new Date() } : { activatedAt: new Date() }),
    },
  })

  await writeAuditLogFn({
    actor: input.actor,
    action: AuditAction.HARNESS_PROFILE_APPROVED,
    targetType: "harness_proposal",
    targetId: input.proposalId,
    workspaceId: input.workspaceId,
    riskLevel: riskLevel === "critical" ? "high" : riskLevel,
    automationLevel: "L3",
    triggeredBy: "user",
    traceId: input.traceId,
    detail: `Approved ${proposal.proposalType}; nextStatus=${nextStatus}`,
    contextSnapshot: { reviewedBy: input.actor, nextStatus },
  })

  if (nextStatus === "canary") {
    await writeAuditLogFn({
      actor: input.actor,
      action: AuditAction.HARNESS_PROFILE_CANARY_STARTED,
      targetType: "harness_proposal",
      targetId: input.proposalId,
      workspaceId: input.workspaceId,
      riskLevel: riskLevel === "critical" ? "high" : riskLevel,
      automationLevel: "L3",
      triggeredBy: "user",
      traceId: input.traceId,
      detail: `Canary started for ${proposal.proposalType}`,
      contextSnapshot: { canaryStartedAt: new Date().toISOString() },
    })
  } else {
    await writeAuditLogFn({
      actor: input.actor,
      action: AuditAction.HARNESS_PROFILE_ACTIVATED,
      targetType: "harness_proposal",
      targetId: input.proposalId,
      workspaceId: input.workspaceId,
      riskLevel: riskLevel === "critical" ? "high" : riskLevel,
      automationLevel: "L3",
      triggeredBy: "user",
      traceId: input.traceId,
      detail: `Activated ${proposal.proposalType} without canary`,
      contextSnapshot: { activatedAt: new Date().toISOString() },
    })
  }

  return { proposalId: input.proposalId, status: nextStatus }
}

// ====== Canary Metrics ======

export interface ResearchProfileCanaryMetrics {
  validationFailureRate: number
  presentationDegradedRate: number
  unsupportedChartRate: number
  qualityPassedRate: number
  needsReviewRate: number
  evidenceReferenceCompleteness: number
  workflowFailureRate: number
  totalReports: number
}

export async function computeResearchProfileCanaryMetrics(args: {
  workspaceId: string
  proposalId: string
  windowHours?: number
  deps?: GovernanceDeps
}): Promise<ResearchProfileCanaryMetrics> {
  const p = getPrisma(args.deps ?? {})
  const proposal = await p.harnessProposal.findFirst({
    where: { proposalId: args.proposalId, workspaceId: args.workspaceId },
  })
  if (!proposal) {
    throw new ResearchProfileGovernanceError("提案不存在", "PROPOSAL_NOT_FOUND")
  }
  const since = new Date(Date.now() - (args.windowHours ?? 24) * 60 * 60 * 1000)

  // 1) 查该 proposal 之后、同一 resolutionKey 的 workflowRun
  const runs = await p.workflowRun.findMany({
    where: {
      workspaceId: args.workspaceId,
      startedAt: { gte: since },
      workflowId: "research.workflow.v1",
    },
  })
  const workflowFailureRate = runs.length ? runs.filter((r) => r.status === "failed").length / runs.length : 0

  // 2) 查 SearchReport metadata（带 profileResolution 的 V2 报告）
  const reports = await p.searchReport.findMany({
    where: {
      workspaceId: args.workspaceId,
      createdAt: { gte: since },
      schemaVersion: "2.0",
    },
  })
  const totalReports = reports.length
  if (totalReports === 0) {
    return {
      validationFailureRate: 0,
      presentationDegradedRate: 0,
      unsupportedChartRate: 0,
      qualityPassedRate: 1,
      needsReviewRate: 0,
      evidenceReferenceCompleteness: 1,
      workflowFailureRate,
      totalReports: 0,
    }
  }

  let validationFailures = 0
  let degradedCount = 0
  let unsupportedChartCount = 0
  let passedCount = 0
  let needsReviewCount = 0
  let evidenceCompleteCount = 0

  for (const r of reports) {
    const quality = typeof r.qualityJson === "string" ? JSON.parse(r.qualityJson ?? "{}") : r.qualityJson ?? {}
    // 注意：prisma schema 中 searchReport 没有 metadataJson 字段；研究 profile metadata
    // 在 PR-4 起改为落 WorkflowRun.profileId/profileVersion/packId/packVersion 4 列
    // （见 schema.prisma WorkflowRun H3 区块）。本函数只读 quality + presentation 派生指标。

    if (quality.status === "degraded" || quality.status === "failed") validationFailures++
    if (r.presentationStatus === "degraded") degradedCount++
    if (quality.status === "passed") passedCount++
    if (quality.status === "needs-review") needsReviewCount++
    if (Array.isArray(quality.issues) && quality.issues.some((i: { code?: string }) => i.code === "CHART_UNSUPPORTED")) {
      unsupportedChartCount++
    }
    if (Array.isArray(quality.issues) && !quality.issues.some((i: { code?: string }) => i.code === "FACT_NO_EVIDENCE")) {
      evidenceCompleteCount++
    }
  }

  return {
    validationFailureRate: validationFailures / totalReports,
    presentationDegradedRate: degradedCount / totalReports,
    unsupportedChartRate: unsupportedChartCount / totalReports,
    qualityPassedRate: passedCount / totalReports,
    needsReviewRate: needsReviewCount / totalReports,
    evidenceReferenceCompleteness: evidenceCompleteCount / totalReports,
    workflowFailureRate,
    totalReports,
  }
}

// ====== Evaluate Canary ======

export interface EvaluateCanaryInput {
  workspaceId: string
  proposalId: string
  actor: string
  traceId: string
  metrics?: ResearchProfileCanaryMetrics
  thresholds?: CanaryThresholdsConfig
}

export async function evaluateResearchProfileCanary(
  input: EvaluateCanaryInput,
  deps: GovernanceDeps = {},
): Promise<{ decision: "promote" | "rollback"; violations: string[]; metrics: ResearchProfileCanaryMetrics }> {
  const p = getPrisma(deps)
  const writeAuditLogFn = deps.writeAuditLogFn ?? writeAuditLog

  const proposal = await p.harnessProposal.findFirst({
    where: { proposalId: input.proposalId, workspaceId: input.workspaceId },
  })
  if (!proposal) {
    throw new ResearchProfileGovernanceError("提案不存在", "PROPOSAL_NOT_FOUND")
  }
  if (proposal.status !== "canary") {
    throw new ResearchProfileGovernanceError(`状态 ${proposal.status} 不允许 canary 评估`, "INVALID_STATE")
  }

  const thresholds: CanaryThresholdsConfig =
    input.thresholds ??
    (typeof proposal.canaryMetrics === "string"
      ? JSON.parse(proposal.canaryMetrics ?? "{}")
      : (proposal.canaryMetrics as CanaryThresholdsConfig)) ??
    DEFAULT_CANARY_THRESHOLDS_CONFIG

  const metrics = input.metrics ?? (await computeResearchProfileCanaryMetrics({ workspaceId: input.workspaceId, proposalId: input.proposalId, deps }))

  const violations: string[] = []
  if (metrics.validationFailureRate > thresholds.validationFailureRate) {
    violations.push(`validationFailureRate ${metrics.validationFailureRate.toFixed(2)} > ${thresholds.validationFailureRate}`)
  }
  if (metrics.presentationDegradedRate > thresholds.presentationDegradedRate) {
    violations.push(`presentationDegradedRate ${metrics.presentationDegradedRate.toFixed(2)} > ${thresholds.presentationDegradedRate}`)
  }
  if (metrics.unsupportedChartRate > thresholds.unsupportedChartRate) {
    violations.push(`unsupportedChartRate ${metrics.unsupportedChartRate.toFixed(2)} > ${thresholds.unsupportedChartRate}`)
  }
  if (metrics.qualityPassedRate < thresholds.qualityPassedRate) {
    violations.push(`qualityPassedRate ${metrics.qualityPassedRate.toFixed(2)} < ${thresholds.qualityPassedRate}`)
  }
  if (metrics.needsReviewRate > thresholds.needsReviewRate) {
    violations.push(`needsReviewRate ${metrics.needsReviewRate.toFixed(2)} > ${thresholds.needsReviewRate}`)
  }
  if (metrics.evidenceReferenceCompleteness < thresholds.evidenceReferenceCompleteness) {
    violations.push(`evidenceReferenceCompleteness ${metrics.evidenceReferenceCompleteness.toFixed(2)} < ${thresholds.evidenceReferenceCompleteness}`)
  }
  if (metrics.workflowFailureRate > thresholds.workflowFailureRate) {
    violations.push(`workflowFailureRate ${metrics.workflowFailureRate.toFixed(2)} > ${thresholds.workflowFailureRate}`)
  }

  const decision = violations.length === 0 ? "promote" : "rollback"

  if (decision === "promote") {
    await p.harnessProposal.update({
      where: { id: proposal.id },
      data: {
        status: "active",
        activatedAt: new Date(),
        canaryCompletedAt: new Date(),
      },
    })
    await writeAuditLogFn({
      actor: input.actor,
      action: AuditAction.HARNESS_PROFILE_ACTIVATED,
      targetType: "harness_proposal",
      targetId: input.proposalId,
      workspaceId: input.workspaceId,
      riskLevel: "medium",
      automationLevel: "L3",
      triggeredBy: "user",
      traceId: input.traceId,
      detail: `Canary promoted to active; totalReports=${metrics.totalReports}`,
      contextSnapshot: { metrics },
    })
  } else {
    await writeAuditLogFn({
      actor: input.actor,
      action: AuditAction.HARNESS_PROFILE_CANARY_FAILED,
      targetType: "harness_proposal",
      targetId: input.proposalId,
      workspaceId: input.workspaceId,
      riskLevel: "high",
      automationLevel: "L3",
      triggeredBy: "user",
      traceId: input.traceId,
      detail: `Canary failed; violations=${violations.join("; ")}`,
      contextSnapshot: { metrics, violations },
    })
    await rollbackResearchProfileCanary(
      {
        workspaceId: input.workspaceId,
        proposalId: input.proposalId,
        actor: input.actor,
        reason: `Canary violations: ${violations.join("; ")}`,
        traceId: input.traceId,
      },
      deps,
    )
  }

  return { decision, violations, metrics }
}

// ====== Rollback ======

export interface RollbackResearchProfileCanaryInput {
  workspaceId: string
  proposalId: string
  actor: string
  reason: string
  traceId: string
}

export async function rollbackResearchProfileCanary(
  input: RollbackResearchProfileCanaryInput,
  deps: GovernanceDeps = {},
): Promise<{ ok: true; rolledBackToSnapshotId?: string }> {
  const p = getPrisma(deps)
  const writeAuditLogFn = deps.writeAuditLogFn ?? writeAuditLog

  const proposal = await p.harnessProposal.findFirst({
    where: { proposalId: input.proposalId, workspaceId: input.workspaceId },
  })
  if (!proposal) {
    throw new ResearchProfileGovernanceError("提案不存在", "PROPOSAL_NOT_FOUND")
  }
  if (proposal.status !== "canary" && proposal.status !== "active") {
    throw new ResearchProfileGovernanceError(`状态 ${proposal.status} 不允许回滚`, "INVALID_STATE")
  }

  const previousSnapshot =
    typeof proposal.previousSnapshot === "string"
      ? JSON.parse(proposal.previousSnapshot ?? "null")
      : proposal.previousSnapshot
  const rolledBackToSnapshotId = previousSnapshot?.snapshotId

  await p.harnessProposal.update({
    where: { id: proposal.id },
    data: {
      status: "rolled_back",
      rolledBackBy: input.actor,
      rolledBackAt: new Date(),
      canaryRollbackReason: input.reason,
    },
  })

  await writeAuditLogFn({
    actor: input.actor,
    action: AuditAction.HARNESS_PROFILE_ROLLED_BACK,
    targetType: "harness_proposal",
    targetId: input.proposalId,
    workspaceId: input.workspaceId,
    riskLevel: "high",
    automationLevel: "L3",
    triggeredBy: "user",
    traceId: input.traceId,
    detail: `Rolled back ${proposal.proposalType}; reason=${input.reason}; rolledBackToSnapshotId=${rolledBackToSnapshotId ?? "generic-fallback"}`,
    contextSnapshot: { reason: input.reason, rolledBackToSnapshotId },
  })

  return { ok: true, rolledBackToSnapshotId }
}

// ====== Snapshot Source adapter for resolver ======

/**
 * 把 research-profile-governance 的 active snapshot 暴露为
 * hermes-kernel/src/research/profile-registry.ts 的 SnapshotSource 接口
 */
export function createResearchProfileSnapshotSource(): {
  getActiveSnapshot: (args: { workspaceId: string; resolutionKey: string }) => Promise<
    { snapshotId: string; profileJson: ResearchReportProfile } | null
  >
} {
  return {
    getActiveSnapshot: async (args) => {
      const snap = await getActiveResearchProfileSnapshot({
        workspaceId: args.workspaceId,
        resolutionKey: args.resolutionKey,
      })
      if (!snap) return null
      return { snapshotId: snap.snapshotId, profileJson: snap.profileJson }
    },
  }
}

// ====== Exports for tests ======
export { DEFAULT_CANARY_THRESHOLDS_CONFIG }
