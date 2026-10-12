/**
 * 能力晋升服务（N5 follow-up：DB 接线 + 触发入口）
 *
 * 把 N5-4 的 proposePromotion 编排接到真实 prisma：
 *   读实现 → 构造真实 ScorecardDataSource + PromotionWriteDeps → proposePromotion。
 *
 * 三域归属：Hermes Control Kernel 治理面写路径。禁止在路由内直接操作 prisma。
 */
import { prisma } from "@/lib/prisma"
import {
  RegistryServiceError,
  type GovernanceContext,
} from "../registry-service"
import type { CapabilityLifecycle, EvaluationReport } from "@orrix/agent-os/event-contracts"
import {
  proposePromotion,
  type PromotionProposalResult,
} from "./promotion-proposal"
import {
  buildScorecard,
  toEvaluationReport,
} from "./scorecard-builder"
import { createPrismaScorecardDataSource } from "./prisma-datasource"
import { createPrismaPromotionWrites } from "./prisma-promotion-writes"
import { DEFAULT_SCORECARD_CONFIG } from "./config"

/** workspace 隔离查询条件（模板级 null + 同 workspace 可读）。 */
function workspaceScope(workspaceId: string) {
  return { OR: [{ workspaceId: null }, { workspaceId }] }
}

/** 晋升目标（draft→shadow→canary→active；active/deprecated/revoked 无晋升目标）。 */
const PROMOTION_TARGET: Partial<Record<CapabilityLifecycle, CapabilityLifecycle>> = {
  draft: "shadow",
  shadow: "canary",
  canary: "active",
}

/**
 * 只读五维 Scorecard（不产提案、不迁移）。返回契约形态的 EvaluationReport，
 * 供 GET /scorecard 观测。晋升目标由当前生命周期推导（门禁判定与 from/to 无关）。
 */
export async function computeScorecard(
  workspaceId: string,
  implementationId: string,
): Promise<EvaluationReport> {
  const implRow = await prisma.orrixCapabilityImplementation.findFirst({
    where: { implementationId, ...workspaceScope(workspaceId) },
    orderBy: { createdAt: "desc" },
  })
  if (!implRow) {
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力实现不存在")
  }
  const from = implRow.lifecycle as CapabilityLifecycle
  const to = PROMOTION_TARGET[from] ?? from

  const deps = createPrismaScorecardDataSource(workspaceId)
  const scorecard = await buildScorecard(deps, DEFAULT_SCORECARD_CONFIG, {
    workspaceId,
    capabilityId: implRow.capabilityId,
    implementationId,
    from,
    to,
  })
  return toEvaluationReport(scorecard)
}

/**
 * 触发能力晋升（读真实 DB → 五维 Scorecard → 门禁 → 提案 + 审批单）。
 * 门禁不达标 → 返回 proposed=false（blockedReasons），不产审批单、不迁移。
 */
export async function promoteCapability(
  ctx: GovernanceContext,
  implementationId: string,
  target: CapabilityLifecycle,
): Promise<PromotionProposalResult> {
  const implRow = await prisma.orrixCapabilityImplementation.findFirst({
    where: { implementationId, ...workspaceScope(ctx.workspaceId) },
    orderBy: { createdAt: "desc" },
  })
  if (!implRow) {
    throw new RegistryServiceError("CAPABILITY_NOT_FOUND", 404, "能力实现不存在")
  }

  const deps = createPrismaScorecardDataSource(ctx.workspaceId)
  const writes = createPrismaPromotionWrites({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
  })

  return proposePromotion({
    deps,
    config: DEFAULT_SCORECARD_CONFIG,
    writes,
    ctx: {
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      policySnapshotVersion: ctx.policySnapshotVersion,
    },
    input: {
      implementationId,
      capabilityId: implRow.capabilityId,
      from: implRow.lifecycle as CapabilityLifecycle,
      to: target,
    },
  })
}
