/**
 * ScenarioPack Token 守卫
 *
 * 三域归属：Hermes / Governance
 *
 * ⚠️ P2 复盘发现#B（2026-07-27）：本模块已实现但尚未接入 WorkflowRun 执行引擎。
 *   guardScenarioLlmCall 无任何调用方（仅 start/route.ts:158 注释引用）。
 *   接入条件：WorkflowRun dispatcher 在执行 LLM 节点前需调用本守卫做 fail-closed 拦截。
 *   在接入前，tokenPolicy 的白名单与 maxRealLlmCalls 不生效，仅 BudgetPolicy 兜底。
 *
 * 在 WorkflowRun 执行期间，拦截非白名单节点的 LLM 调用。
 * 与 BudgetPolicy 联动：tokenPolicy 只能收紧不能放宽 BudgetPolicy。
 *
 * 工作流程：
 *   1. 从 campaign.targetScenarioIds 解析 ScenarioPack（取 ctx.scenarioId 对应场景）
 *   2. 读取 tokenPolicy.allowedLlmNodeIds 和 maxRealLlmCalls
 *   3. 检查 nodeType 是否在白名单内
 *   4. 从 AuditLog 统计当日该 binding 的 invite.onboarding.scenario.started 事件次数
 *      （作为 LLM 调用计数近似）
 *   5. 检查是否超过 maxRealLlmCalls
 *   6. 写审计 SCENARIO_ABANDONED（当节点被拦截时，fail-closed）
 *
 * 安全原则：fail-closed —— 场景不可解析时也拒绝调用并写审计。
 */

import { prisma } from "@/lib/prisma"
import {
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import {
  resolveScenarioRef,
} from "@orrix/agent-os/sdk"
import {
  checkTokenPolicy,
} from "./scenario-validator"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"

export interface ScenarioTokenGuardContext {
  workspaceId: string
  bindingId: string
  campaignId: string
  scenarioId: string
}

export interface ScenarioTokenGuardResult {
  allowed: boolean
  reason: string
  remaining?: number
}

/**
 * 检查当前节点是否允许调用真实 LLM。
 *
 * 从 ScenarioPack.tokenPolicy 读取 allowedLlmNodeIds，
 * 从 AuditLog 统计当日该 binding 的 LLM 调用次数（近似为 scenario.started 事件数）。
 *
 * @param ctx - 守卫上下文（workspace / binding / campaign / scenario）
 * @param nodeType - 请求调用 LLM 的节点类型 ID
 */
export async function guardScenarioLlmCall(
  ctx: ScenarioTokenGuardContext,
  nodeType: string,
): Promise<ScenarioTokenGuardResult> {
  const { workspaceId, bindingId, scenarioId } = ctx

  // 1. 解析 ScenarioPack 获取 tokenPolicy
  const resolution = resolveScenarioRef(scenarioId, DEFAULT_PACK_ID)
  if (!resolution.resolved || !resolution.scenario) {
    // 场景不可解析 → fail-closed，不放行
    const reason = `scenario_unresolvable: ${resolution.errors.join("; ")}`
    await writeAbandonedAudit(ctx, nodeType, reason, resolution.errors)
    return { allowed: false, reason }
  }

  const tokenPolicy = resolution.scenario.tokenPolicy

  // 2. 统计当日该 binding 的 LLM 调用次数
  //    （近似：以 invite.onboarding.scenario.started 事件数作为计数）
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)

  const currentCallCount = await prisma.auditLog.count({
    where: {
      workspaceId,
      action: AuditAction.INVITE_ONBOARDING_SCENARIO_STARTED,
      targetType: "TesterWorkspaceBinding",
      targetId: bindingId,
      createdAt: { gte: dayStart },
    },
  })

  // 3. checkTokenPolicy 纯函数裁决
  const result = checkTokenPolicy(tokenPolicy, nodeType, currentCallCount)

  if (!result.allowed) {
    await writeAbandonedAudit(ctx, nodeType, result.reason, [])
    return {
      allowed: false,
      reason: result.reason,
      remaining: result.remainingCalls,
    }
  }

  return {
    allowed: true,
    reason: "ok",
    remaining: result.remainingCalls,
  }
}

/**
 * 写 SCENARIO_ABANDONED 审计日志。
 *
 * 节点被拦截时记录，建立"策略拦截-审计"可追溯链条。
 * 审计写入失败不阻塞守卫的拒绝决策（守卫结果已返回 allowed=false）。
 */
async function writeAbandonedAudit(
  ctx: ScenarioTokenGuardContext,
  nodeType: string,
  reason: string,
  errors: string[],
): Promise<void> {
  try {
    // P0-D 修复：status=failed 路径用 createAuditEntry + updateAuditEntry 预记录模式
    const _entry = await createAuditEntry({
      workspaceId: ctx.workspaceId,
      actor: "system",
      action: AuditAction.SCENARIO_ABANDONED,
      targetType: "TesterWorkspaceBinding",
      targetId: ctx.bindingId,
      detail: `Scenario LLM 调用被拦截: node=${nodeType}, reason=${reason}`,
      riskLevel: "high",
      triggeredBy: "system",
      contextSnapshot: {
        campaignId: ctx.campaignId,
        scenarioId: ctx.scenarioId,
        bindingId: ctx.bindingId,
        nodeType,
        reason,
        errors,
      },
    })
    await updateAuditEntry({
      auditId: _entry.auditId,
      status: "failed",
    })
  } catch {
    // 审计写入失败不阻塞守卫决策
  }
}
