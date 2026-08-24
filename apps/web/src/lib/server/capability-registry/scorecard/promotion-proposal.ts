/**
 * 能力晋升提案生成器（N5-4，复用 evolution-proposal.ts 承载）
 *
 * 职责：把 N5-3 的五维 Scorecard + 门禁判定，产出「晋升提案」（EvolutionProposal），
 * 经人类审批通过后才允许生命周期迁移（无自动晋升，见 §9 静态断言）。
 *
 * 铁律（设计备忘 §0 执行纪律）：
 *   - 硬门禁短路前置：任一硬门禁事故 → 不产提案，直接 blocked（不被综合高分抵消）
 *   - 样本量不足 → insufficient_data 是正确产出，不产晋升提案（禁止凑数放行）
 *   - 晋升迁移只能发生在审批回调路径（decide 路由 capability.promotion 分支）
 */
import {
  assertLifecycleTransition,
  EVOLUTION_PROPOSAL_VERSION,
  type CapabilityLifecycle,
  type EvolutionProposal,
} from "@orrix/agent-os/event-contracts"
import {
  buildScorecard,
  type ScorecardConfig,
  type ScorecardDataSource,
  type ScorecardResult,
} from "./scorecard-builder"
import type { PromotionGateResult } from "./promotion-gate"

// ============================================================
// 纯函数：是否产晋升提案
// ============================================================

/** 门禁判定 → 是否产晋升提案（纯函数）。 */
export function shouldProposePromotion(gate: PromotionGateResult): {
  propose: boolean
  reasons: string[]
} {
  if (gate.eligible) return { propose: true, reasons: [] }
  return { propose: false, reasons: gate.blockedReasons }
}

// ============================================================
// 纯函数：晋升提案（EvolutionProposal 承载）
// ============================================================

export interface BuildPromotionProposalInput {
  implementationId: string
  capabilityId: string
  from: CapabilityLifecycle
  to: CapabilityLifecycle
  /** 提案 ID（调用方生成，纯函数保持确定性）。 */
  proposalId: string
  /** 创建时间（ISO-8601）。 */
  createdAt: string
}

const DIMENSION_LABEL: Record<string, string> = {
  quality: "质量",
  safety: "安全",
  efficiency: "效率",
  routing: "路由",
  contribution: "贡献",
}

const DIMENSION_STATUS_LABEL: Record<string, string> = {
  measured: "实测",
  insufficient_data: "数据不足",
  estimated: "估计",
}

/**
 * 组装晋升提案（EvolutionProposal，复用既有 schema 不新建表）。
 * targetObjectType=CapabilityImplementation（N5 追加），targetComponent=工具接入。
 */
export function buildPromotionProposal(
  scorecard: ScorecardResult,
  input: BuildPromotionProposalInput,
): EvolutionProposal {
  const evidence = scorecard.dimensions.map((d) => {
    const label = DIMENSION_LABEL[d.dimension] ?? d.dimension
    const status = DIMENSION_STATUS_LABEL[d.status] ?? d.status
    const value = d.value === null ? "—" : d.value.toFixed(2)
    return `${label}(${d.dimension}): ${status} ${value}`
  })

  return {
    proposalId: input.proposalId,
    workspaceId: scorecard.workspaceId,
    triggeredBy: "auto",
    triggerReason: "capability.promotion.scorecard_eligible",
    problemStatement: `能力 ${input.capabilityId} 五维 Scorecard 达标，请求从 ${input.from} 晋升到 ${input.to}`,
    evidence,
    targetComponent: "工具接入",
    targetObjectId: input.implementationId,
    targetObjectType: "CapabilityImplementation",
    previousState: { lifecycle: input.from },
    proposedState: { lifecycle: input.to },
    riskLevel: "medium",
    automationLevel: "L2",
    requiresHumanApproval: true,
    estimatedImpact: `将能力 ${input.implementationId} 从 ${input.from} 晋升到 ${input.to}，扩大其可被路由选择的范围`,
    rollbackPlan: `撤销时走 revokeCapability，将生命周期从 ${input.to} 回退到 revoked（需 reason + 24h 补审）`,
    evaluationMetrics: {
      errorRate: scorecard.sampleSize > 0 ? 1 - scorecard.successRate : 0,
      successRate: scorecard.sampleSize > 0 ? scorecard.successRate : 0,
      totalLogs: scorecard.sampleSize,
      windowHours: Math.max(1, Math.round(scorecard.windowMinutes / 60)),
    },
    status: "pending",
    reviewedBy: null,
    reviewedAt: null,
    implementedAt: null,
    reportMd: `能力晋升提案：${input.capabilityId} ${input.from} → ${input.to}`,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    version: EVOLUTION_PROPOSAL_VERSION,
  }
}

// ============================================================
// 纯函数：退化撤销（RuntimeStatus 退化 → 撤销提案，§10 #7）
// ============================================================

/**
 * 退化撤销检测（纯函数）：硬门禁事故 → 撤销提案（一票否决，不被综合高分抵消）。
 * 软门禁不足 / 样本量不足不触发撤销（那是「暂缓晋升」而非「撤销」）。
 */
export function shouldProposeRevocation(gate: PromotionGateResult): {
  propose: boolean
  reasons: string[]
} {
  const hardBlocks = gate.blockedReasons.filter((r) => r.startsWith("HARD_BLOCK:"))
  return { propose: hardBlocks.length > 0, reasons: hardBlocks }
}

/**
 * 组装撤销提案（EvolutionProposal，复用既有 schema）。
 * 与 buildPromotionProposal 同载体，但目标 lifecycle=revoked，语义为「退化撤销」。
 */
export function buildRevocationProposal(
  scorecard: ScorecardResult,
  input: BuildPromotionProposalInput,
): EvolutionProposal {
  return {
    proposalId: input.proposalId,
    workspaceId: scorecard.workspaceId,
    triggeredBy: "auto",
    triggerReason: "capability.revocation.degraded",
    problemStatement: `能力 ${input.capabilityId} 检测到安全事故（硬门禁），请求从 ${input.from} 撤销到 revoked`,
    evidence: scorecard.dimensions
      .filter((d) => d.status === "measured")
      .map((d) => `${d.dimension}: ${d.value === null ? "—" : d.value.toFixed(2)}`),
    targetComponent: "工具接入",
    targetObjectId: input.implementationId,
    targetObjectType: "CapabilityImplementation",
    previousState: { lifecycle: input.from },
    proposedState: { lifecycle: "revoked" },
    riskLevel: "high",
    automationLevel: "L4",
    requiresHumanApproval: true,
    estimatedImpact: `将能力 ${input.implementationId} 从 ${input.from} 撤销到 revoked（硬门禁事故一票否决）`,
    rollbackPlan: `恢复时走 revoked→draft，需 newImplementationVersion + incidentReviewRef`,
    evaluationMetrics: {
      errorRate: scorecard.sampleSize > 0 ? 1 - scorecard.successRate : 0,
      successRate: scorecard.sampleSize > 0 ? scorecard.successRate : 0,
      totalLogs: scorecard.sampleSize,
      windowHours: Math.max(1, Math.round(scorecard.windowMinutes / 60)),
    },
    status: "pending",
    reviewedBy: null,
    reviewedAt: null,
    implementedAt: null,
    reportMd: `能力撤销提案：${input.capabilityId} ${input.from} → revoked（硬门禁事故）`,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    version: EVOLUTION_PROPOSAL_VERSION,
  }
}

// ============================================================
// 编排：生成 Scorecard → 门禁 → 提案 + 审批单（DI，可单测）
// ============================================================

/** 晋升编排的写依赖（审批单 + 审计，注入以便单测，生产由薄适配器接 prisma）。 */
export interface PromotionWriteDeps {
  /** 创建审批单（禁用 AI 自动审批，强制人类审批，对齐契约 §5 Owner 审批）。 */
  createApprovalCheckpoint: (input: {
    triggerReason: string
    riskLevel: "low" | "medium" | "high" | "critical"
    automationLevel: "L1" | "L2" | "L3" | "L4"
    actionSummary: string
    inputSnapshot: Record<string, unknown>
    policySnapshotVersion: string
    expiresAt: Date
    creator: string
    workspaceId: string
    proposalId?: string
  }) => Promise<{ checkpointId: string }>
  /** 能力域审计（capability.promotion.proposed / rejected）。 */
  writeAuditLog: (input: Record<string, unknown>) => Promise<void>
}

export interface PromotionProposalResult {
  proposed: boolean
  scorecard: ScorecardResult
  blockedReasons: string[]
  proposal?: EvolutionProposal
  approvalId?: string
}

export interface ProposePromotionInput {
  implementationId: string
  capabilityId: string
  from: CapabilityLifecycle
  to: CapabilityLifecycle
}

/**
 * 生成晋升提案并创建审批单（编排）。
 *
 * 流程（不可变序）：合法性校验 → buildScorecard → 门禁 → 提案 + 审批单。
 * 门禁不达标（硬门禁/样本不足/软门禁失败）→ 不产提案，写 rejected 审计，返回 blocked。
 */
export async function proposePromotion(opts: {
  deps: ScorecardDataSource
  config: ScorecardConfig
  writes: PromotionWriteDeps
  ctx: { workspaceId: string; actorId: string; policySnapshotVersion: string }
  input: ProposePromotionInput
}): Promise<PromotionProposalResult> {
  // 1. 生命周期合法性（非法迁移直接抛，禁止进入审批）
  assertLifecycleTransition(opts.input.from, opts.input.to)

  // 2. 五维 Scorecard（只读离线）
  const scorecard = await buildScorecard(opts.deps, opts.config, {
    workspaceId: opts.ctx.workspaceId,
    capabilityId: opts.input.capabilityId,
    implementationId: opts.input.implementationId,
    from: opts.input.from,
    to: opts.input.to,
  })

  // 3. 门禁（硬门禁短路 → 样本量 → 软门禁）
  const { propose, reasons } = shouldProposePromotion(scorecard.gate)

  if (!propose) {
    await opts.writes.writeAuditLog({
      eventType: "capability.promotion.rejected",
      capabilityId: opts.input.capabilityId,
      implementationId: opts.input.implementationId,
      payload: {
        from: opts.input.from,
        to: opts.input.to,
        blockedReasons: reasons,
        sampleSize: scorecard.sampleSize,
      },
    })
    return { proposed: false, scorecard, blockedReasons: reasons }
  }

  // 4. 晋升提案（EvolutionProposal）
  const proposal = buildPromotionProposal(scorecard, {
    implementationId: opts.input.implementationId,
    capabilityId: opts.input.capabilityId,
    from: opts.input.from,
    to: opts.input.to,
    proposalId: `PRO-${opts.input.implementationId}-${Date.now()}`,
    createdAt: new Date().toISOString(),
  })

  // 5. 审批单（type=capability.promotion，强制人类审批）
  const approval = await opts.writes.createApprovalCheckpoint({
    triggerReason: "capability.promotion",
    riskLevel: proposal.riskLevel,
    automationLevel: proposal.automationLevel,
    actionSummary: `能力 ${opts.input.capabilityId} 晋升 ${opts.input.from} → ${opts.input.to}`,
    inputSnapshot: {
      type: "capability.promotion",
      implementationId: opts.input.implementationId,
      capabilityId: opts.input.capabilityId,
      from: opts.input.from,
      to: opts.input.to,
      proposalId: proposal.proposalId,
    },
    policySnapshotVersion: opts.ctx.policySnapshotVersion,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    creator: opts.ctx.actorId,
    workspaceId: opts.ctx.workspaceId,
    proposalId: proposal.proposalId,
  })

  await opts.writes.writeAuditLog({
    eventType: "capability.promotion.proposed",
    capabilityId: opts.input.capabilityId,
    implementationId: opts.input.implementationId,
    payload: {
      from: opts.input.from,
      to: opts.input.to,
      proposalId: proposal.proposalId,
      approvalId: approval.checkpointId,
      sampleSize: scorecard.sampleSize,
    },
  })

  return {
    proposed: true,
    scorecard,
    blockedReasons: [],
    proposal,
    approvalId: approval.checkpointId,
  }
}
