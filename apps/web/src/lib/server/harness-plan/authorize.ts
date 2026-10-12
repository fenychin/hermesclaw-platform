/**
 * HarnessPlan 授权签发与校验（N3-3 编排层）
 *
 * 授权模型（docs/n3/harness-plan-design.md §4）：
 *   - auto-policy：低风险（无审批门）策略内自动签发。
 *   - human-approval：高风险（plan.approvalGateRequired）必须经审批检查点。
 * 校验：planHash 匹配 + 未过期 + scope 覆盖全部节点。
 *
 * 本文件是编排层（可触 DB/审批），依赖通过 DI 注入；签发/校验逻辑本身确定性。
 */
import type { HarnessPlanV1, HarnessAuthorizationV1 } from "@orrix/agent-os/event-contracts"
import { HARNESS_AUDIT_EVENT } from "@orrix/agent-os/event-contracts"

export interface AuthorizeDeps {
  /** 创建审批检查点（高风险签发时调用）。 */
  createApprovalCheckpoint: (input: {
    workspaceId: string
    reason: string
    planHash: string
  }) => Promise<{ checkpointId: string }>
  /** 审计写（外部写路径 fail-closed，复用 N1 封装）。 */
  writeAudit: (eventType: string, payload: Record<string, unknown>) => Promise<void>
  now?: () => Date
}

const DEFAULT_TTL_MS = 30 * 60 * 1000 // 30 分钟

/** 签发 HarnessAuthorization。 */
export async function authorizePlan(
  plan: HarnessPlanV1,
  ctx: { workspaceId: string; actorId: string },
  deps: AuthorizeDeps,
): Promise<HarnessAuthorizationV1> {
  const now = (deps.now ?? (() => new Date()))()
  const scope = {
    allowedNodeIds: plan.nodes.map((n) => n.nodeId),
    allowedToolScopes: [] as string[],
    maxCostUsd: plan.budget.maxCostUsd,
    maxExternalActions: plan.budget.maxExternalActions,
  }

  let approvalRef: string | null = null
  let issuanceMode: "auto-policy" | "human-approval" = "auto-policy"

  if (plan.approvalGateRequired) {
    issuanceMode = "human-approval"
    const checkpoint = await deps.createApprovalCheckpoint({
      workspaceId: ctx.workspaceId,
      reason: `HarnessPlan ${plan.planId} 含高风险节点，需人工审批`,
      planHash: plan.planHash,
    })
    approvalRef = checkpoint.checkpointId
  }

  const authorization: HarnessAuthorizationV1 = {
    authorizationId: `auth-${plan.planId}`,
    planId: plan.planId,
    planHash: plan.planHash,
    scope,
    expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS).toISOString(),
    approvalRef,
    issuanceMode,
  }

  await deps.writeAudit(HARNESS_AUDIT_EVENT.PLAN_AUTHORIZED, {
    authorizationId: authorization.authorizationId,
    planId: plan.planId,
    planHash: plan.planHash,
    issuanceMode,
    approvalRef,
    actorId: ctx.actorId,
  })

  return authorization
}

/** 校验授权（纯函数：planHash / 有效期 / scope）。 */
export function verifyAuthorization(
  authz: HarnessAuthorizationV1,
  plan: HarnessPlanV1,
  now: Date,
): { ok: true } | { ok: false; reason: string } {
  if (authz.planId !== plan.planId) {
    return { ok: false, reason: "AUTHZ_PLAN_MISMATCH" }
  }
  if (authz.planHash !== plan.planHash) {
    return { ok: false, reason: "AUTHZ_PLAN_HASH_MISMATCH" }
  }
  if (new Date(authz.expiresAt).getTime() <= now.getTime()) {
    return { ok: false, reason: "AUTHZ_EXPIRED" }
  }
  // F3：human-approval 必须携带审批引用（approved 状态由执行器的 APPROVAL_GATE 节点经 checkApproval 校验）
  if (authz.issuanceMode === "human-approval" && !authz.approvalRef) {
    return { ok: false, reason: "AUTHZ_APPROVAL_REF_MISSING" }
  }
  const allowed = new Set(authz.scope.allowedNodeIds)
  for (const node of plan.nodes) {
    if (!allowed.has(node.nodeId)) {
      return { ok: false, reason: `AUTHZ_SCOPE_NODE_MISSING:${node.nodeId}` }
    }
  }
  return { ok: true }
}
