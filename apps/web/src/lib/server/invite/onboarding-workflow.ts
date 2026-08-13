/**
 * Onboarding Workflow Template —— Stage 4 P0 / P1 增强
 *
 * 三域归属：Hermes 通用（非 Industry Pack）
 *
 * P0：单步、只读、不调真实 LLM 的空 onboarding（0 nodes, 0 edges）
 * P1：当 campaignId 提供时，优先尝试基于 ScenarioPack 的真实 DAG 工作流
 *
 * 设计：
 *   - 优先：如果 campaign 有 ScenarioPack，加载真实 DAG
 *   - 回退：如果 ScenarioPack 不可用，使用空的 P0 工作流
 *   - Workflow 创建 / 复用按 workspaceId + name 唯一定位
 */

import { prisma } from "@/lib/prisma"

export const INVITE_ONBOARDING_WORKFLOW_NAME = "__invite_onboarding__"

/**
 * 获取或创建 onboarding workflow fixture（按 workspaceId 维度）。
 *
 * P1 增强：当 campaignId 提供时，优先加载基于 ScenarioPack 的真实行业 DAG。
 *
 * @param workspaceId - 目标 workspace
 * @param campaignId - 可选的 campaign ID；提供时优先使用 ScenarioPack DAG
 */
export async function ensureOnboardingWorkflow(
  workspaceId: string,
  campaignId?: string,
): Promise<{ workflowId: string; isScenarioBased?: boolean }> {
  // ── P1：优先尝试基于 ScenarioPack 的工作流 ──
  if (campaignId) {
    try {
      const campaign = await prisma.inviteCampaign.findUnique({
        where: { campaignId },
        select: { targetScenarioIds: true },
      })

      if (campaign?.targetScenarioIds) {
        const ids: string[] = JSON.parse(
          campaign.targetScenarioIds,
        )

        if (ids.length > 0) {
          const { startScenarioOnboarding } = await import(
            "./scenario-onboarding"
          )
          const result = await startScenarioOnboarding(
            workspaceId,
            campaignId,
            "system",
            ids,
          )

          if (result.kind === "resolved" && result.workflowId) {
            return {
              workflowId: result.workflowId,
              isScenarioBased: true,
            }
          }
        }
      }
    } catch {
      // 场景解析失败 → 回退到 P0 空工作流
    }
  }

  // ── P0 回退：空 onboarding 工作流 ──

  // 先查复用
  const existing = await prisma.workflow.findFirst({
    where: {
      workspaceId,
      name: INVITE_ONBOARDING_WORKFLOW_NAME,
    },
    select: { id: true },
  })
  if (existing) return { workflowId: existing.id }

  // 创建空 workflow（0 节点）
  const created = await prisma.workflow.create({
    data: {
      id: `wf-onboarding-${workspaceId}`,
      workspaceId,
      name: INVITE_ONBOARDING_WORKFLOW_NAME,
      description:
        "通用邀约 onboarding workflow（Hermes 通用，不挂 Industry Pack；单步只读）",
      status: "active",
      nodes: "[]",
      edges: "[]",
    },
    select: { id: true },
  })
  return { workflowId: created.id }
}
