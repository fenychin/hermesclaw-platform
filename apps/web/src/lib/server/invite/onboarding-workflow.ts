/**
 * Onboarding Workflow Template —— Stage 4 P0
 *
 * 三域归属：Hermes 通用（非 Industry Pack）
 *
 * 单步、只读、不调真实 LLM / 不调 connector / 不查 BudgetPolicy 的 onboarding。
 *
 * 设计：
 *   - 单个 Workflow，1 个 node（noop 或 read-only agent-call）
 *   - Workflow 创建 / 复用按 workspaceId + name="__invite_onboarding__" 唯一定位
 *   - 实际 workflowRun 内部不执行任何业务逻辑，仅创建 Run 记录 + 完成态
 *
 * P0 简化：使用 Workflow 实体最少字段，节点为空数组。
 * TaskEnvelope 通过 dispatchEnvelope 创建 WorkflowRun；consumer 触发 executeWorkflowRun。
 * 因 workflow.nodes 为空，runtime-engine 会把 Run 立即置为 completed（P0 单步）。
 */

import { prisma } from "@/lib/prisma"

export const INVITE_ONBOARDING_WORKFLOW_NAME = "__invite_onboarding__"

/**
 * 获取或创建 onboarding workflow fixture（按 workspaceId 维度）
 */
export async function ensureOnboardingWorkflow(
  workspaceId: string,
): Promise<{ workflowId: string }> {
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