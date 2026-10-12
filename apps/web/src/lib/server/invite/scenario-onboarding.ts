/**
 * Scenario Onboarding — Stage 1 P1
 *
 * 三域归属：Hermes / Governance
 *
 * 替换 P0 中空的 __invite_onboarding__ 工作流，
 * 变为由 Campaign 的 ScenarioPack 资产构建的真实行业工作流。
 *
 * 流程：
 *   1. 根据 campaign 的 targetScenarioIds 解析 ScenarioPack
 *   2. 从 Industry Pack SDK 加载真实 DAG（nodes + edges）
 *   3. 创建/更新 OnboardingWorkflow（含真实节点和边）
 *   4. 返回可用于 dispatchEnvelope 的 workflowId
 *   5. 若 ScenarioPack 无法解析，优雅降级到 P0 空工作流
 *
 * 优雅降级：如果 ScenarioPack 解析失败，不阻塞已有 binding 的
 * onboarding；使用 P0 空工作流，但写 AuditLog 记录失败原因。
 */

import { prisma } from "@/lib/prisma"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import {
  resolveScenarioRef,
  loadIndustryWorkflowDag,
} from "@orrix/agent-os/sdk"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"

export interface ScenarioOnboardingResult {
  kind: "resolved" | "no-scenario" | "scenario-unresolvable" | "fallback-empty"
  workflowId?: string
  workflowName?: string
  scenarioId?: string
  nodeCount?: number
  errors?: string[]
}

/**
 * 启动基于 ScenarioPack 的 onboarding。
 *
 * @param workspaceId - 目标 workspace
 * @param campaignId - 关联的 campaign
 * @param userId - 触发 onboarding 的用户（或 "system"）
 * @param targetScenarioIds - campaign 的 targetScenarioIds（JSON 解析后的数组）
 */
export async function startScenarioOnboarding(
  workspaceId: string,
  campaignId: string,
  userId: string,
  targetScenarioIds: string[],
): Promise<ScenarioOnboardingResult> {
  // 0. 如果没有 scenario，回退 P0 空工作流
  if (!targetScenarioIds || targetScenarioIds.length === 0) {
    return { kind: "no-scenario" }
  }

  // 1. 解析第一个 ScenarioPack
  const primaryScenarioRef = targetScenarioIds[0]
  const resolution = resolveScenarioRef(primaryScenarioRef, DEFAULT_PACK_ID)

  if (!resolution.resolved || !resolution.scenario) {
    // 写审计（P0-D 修复：status=failed 路径用 createAuditEntry + updateAuditEntry 预记录模式）
    try {
      const _entry = await createAuditEntry({
        workspaceId,
        actor: userId,
        action: AuditAction.SCENARIO_PACK_VALIDATION_FAILED,
        targetType: "ScenarioPack",
        targetId: primaryScenarioRef,
        detail: `ScenarioPack 解析失败: ${resolution.errors.join("; ")}`,
        riskLevel: "medium",
        triggeredBy: "user",
        contextSnapshot: {
          campaignId,
          scenarioRef: primaryScenarioRef,
          errors: resolution.errors,
        },
      })
      await updateAuditEntry({
        auditId: _entry.auditId,
        status: "failed",
      })
    } catch {
      // 审计写入失败不阻塞主流程
    }

    return {
      kind: "scenario-unresolvable",
      errors: resolution.errors,
    }
  }

  const scenario = resolution.scenario

  // 2. 尝试加载真实 DAG
  let dag: { nodes: unknown[]; edges: unknown[] } | null = null
  if (resolution.resolvedWorkflowId && scenario.packId) {
    try {
      dag = loadIndustryWorkflowDag(
        scenario.packId,
        resolution.resolvedWorkflowId,
      )
    } catch {
      // DAG 加载失败 → 降级到空工作流
      dag = null
    }
  }

  // 3. 创建工作流名称
  const workflowName = `__invite_onboarding__${scenario.scenarioId}`

  // 4. 检查是否已存在
  const existing = await prisma.workflow.findFirst({
    where: { workspaceId, name: workflowName },
    select: { id: true, nodes: true },
  })

  if (existing) {
    // 已存在 → 更新节点（如果 DAG 有变化）
    if (dag && dag.nodes && dag.nodes.length > 0) {
      await prisma.workflow.update({
        where: { id: existing.id },
        data: {
          nodes: JSON.stringify(dag.nodes),
          edges: JSON.stringify(dag.edges),
        },
      })
    }

    return {
      kind: "resolved",
      workflowId: existing.id,
      workflowName,
      scenarioId: primaryScenarioRef,
      nodeCount: dag ? dag.nodes.length : 0,
    }
  }

  // 5. 创建新工作流
  const workflowId = `wf-onboarding-${scenario.scenarioId}-${workspaceId.slice(0, 8)}`
  const nodes = dag ? JSON.stringify(dag.nodes) : "[]"
  const edges = dag ? JSON.stringify(dag.edges) : "[]"

  try {
    await prisma.workflow.create({
      data: {
        id: workflowId,
        workspaceId,
        name: workflowName,
        description: `基于场景的 Onboarding: ${scenario.name}`,
        status: "active",
        nodes,
        edges,
      },
    })
  } catch (createErr) {
    // 并发创建可能冲突，尝试查找
    const retryExisting = await prisma.workflow.findFirst({
      where: { workspaceId, name: workflowName },
      select: { id: true },
    })
    if (retryExisting) {
      return {
        kind: "resolved",
        workflowId: retryExisting.id,
        workflowName,
        scenarioId: primaryScenarioRef,
        nodeCount: dag ? dag.nodes.length : 0,
      }
    }
    throw createErr
  }

  // 6. 写审计 — ScenarioPack 解析成功
  // P0-D 修复：经 writeAuditLog 统一入口（status=success 由 writeAuditLog 内部设置）
  try {
    await writeAuditLog({
      workspaceId,
      actor: userId,
      action: AuditAction.SCENARIO_PACK_RESOLVED,
      targetType: "ScenarioPack",
      targetId: primaryScenarioRef,
      detail: `ScenarioPack 解析成功: scenario=${primaryScenarioRef}, workflow=${workflowName}, nodeCount=${dag ? dag.nodes.length : 0}`,
      // AuditRiskLevel 不含 critical；scenario.riskLevel 含 critical → 降级为 high（与 P0-C1 同模式）
      riskLevel: scenario.riskLevel === "critical" ? "high" : scenario.riskLevel,
      automationLevel: scenario.automationLevel as "L1" | "L2" | "L3" | "L4",
      triggeredBy: "user",
      contextSnapshot: {
        campaignId,
        scenarioId: primaryScenarioRef,
        packId: scenario.packId,
        packVersion: scenario.version,
        scenarioVersion: scenario.version,
        workflowTemplateId: resolution.resolvedWorkflowId,
        nodeCount: dag ? dag.nodes.length : 0,
      },
    })
  } catch {
    // 审计写入失败不阻塞主流程
  }

  // 7. 写审计 — Onboarding Scenario 启动
  // P0-D 修复：经 writeAuditLog 统一入口（status=success 由 writeAuditLog 内部设置）
  try {
    await writeAuditLog({
      workspaceId,
      actor: userId,
      action: AuditAction.INVITE_ONBOARDING_SCENARIO_STARTED,
      targetType: "Workflow",
      targetId: workflowId,
      detail: `基于 ScenarioPack 的 onboarding 已启动: scenario=${primaryScenarioRef}, workflowName=${workflowName}`,
      // AuditRiskLevel 不含 critical；scenario.riskLevel 含 critical → 降级为 high（与 P0-C1 同模式）
      riskLevel: scenario.riskLevel === "critical" ? "high" : scenario.riskLevel,
      automationLevel: scenario.automationLevel as "L1" | "L2" | "L3" | "L4",
      triggeredBy: "user",
      contextSnapshot: {
        campaignId,
        scenarioId: primaryScenarioRef,
        workflowId,
        workflowName,
        nodeCount: dag ? dag.nodes.length : 0,
      },
    })
  } catch {
    // 审计写入失败不阻塞主流程
  }

  return {
    kind: "resolved",
    workflowId,
    workflowName,
    scenarioId: primaryScenarioRef,
    nodeCount: dag ? dag.nodes.length : 0,
  }
}
