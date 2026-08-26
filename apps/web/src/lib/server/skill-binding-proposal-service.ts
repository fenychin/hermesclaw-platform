/**
 * skill-binding-proposal-service.ts — 批量技能绑定提案服务
 *
 * D2 修复（2026-07-20）：
 *   将 /api/agents/[id]/skill-bindings PUT 路由的提案创建逻辑提取为共享服务，
 *   供 /api/agents/[id]/skill-bindings 和 /api/brain/agents/[id]/skill-bindings 复用，
 *   避免代码重复，符合 §8.2 三域 Store 隔离的薄门卫设计。
 */
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { createApprovalCheckpoint, PROPOSAL_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"
import { ApiResponse } from "@/lib/server/api-response"
import { ApprovalTriggerReason, ProposalTriggerReason } from "@orrix/agent-os/event-contracts"
import crypto from "crypto"

export interface SkillBindingPatch {
  skillId: string
  enabled: boolean
}

export interface SkillBindingProposalResult {
  ok: true
  data: {
    proposalId: string
    affectedWorkflowRuns: string[]
    orphanPendingBindingCount: number
    addedCount: number
    removedCount: number
  }
}

export interface SkillBindingProposalError {
  ok: false
  response: Response
}

/**
 * 为批量技能绑定变更创建 HarnessProposal + ApprovalCheckpoint + SkillBinding 记录
 *
 * @param workspaceId 工作空间 ID（隔离边界）
 * @param agentId 智能体 ID
 * @param actor 操作者
 * @param patches 绑定变更数组
 */
export async function createSkillBindingProposal(
  workspaceId: string,
  agentId: string,
  actor: string,
  patches: SkillBindingPatch[],
): Promise<SkillBindingProposalResult | SkillBindingProposalError> {
  // 1. 验证 Agent 存在性
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId },
  })
  if (!agent) {
    return {
      ok: false,
      response: ApiResponse.error("智能体不存在", 404),
    }
  }

  // 计算出更新后的全量绑定列表
  let currentBoundIds: string[] = []
  try {
    currentBoundIds = JSON.parse(agent.bindSkills || "[]")
  } catch {}

  const boundSet = new Set<string>(currentBoundIds)

  for (const patch of patches) {
    if (typeof patch !== "object" || !patch.skillId) {
      return {
        ok: false,
        response: ApiResponse.error("绑定配置格式错误", 400),
      }
    }
    if (patch.enabled) {
      boundSet.add(patch.skillId)
    } else {
      boundSet.delete(patch.skillId)
    }
  }

  const finalSkillIds = Array.from(boundSet)

  // 检查这些技能在 workspace 内是否存在
  const dbSkills = await prisma.skill.findMany({
    where: {
      id: { in: finalSkillIds },
      workspaceId,
    },
  })

  // P1-1 修复：扫描当前 agent 下所有"未决状态"的 SkillBinding
  const pendingBindings = await prisma.skillBinding.findMany({
    where: {
      agentId,
      workspaceId,
      approvalStatus: "pending",
    },
    select: { id: true, skillId: true, approvalCheckpointId: true, createdAt: true },
  })
  const pendingSkillIds = pendingBindings.map((b) => b.skillId)

  // in-flight WorkflowRun
  let affectedWorkflowRuns: string[] = []
  try {
    const inFlightRuns = await prisma.workflowRun.findMany({
      where: {
        agentId,
        workspaceId,
        status: { in: ["pending", "running"] },
      },
      select: { id: true },
      take: 50,
    })
    affectedWorkflowRuns = inFlightRuns.map((r) => r.id)
  } catch {
    // 扫描失败不阻断主流程
  }

  // 3. 创建 HarnessProposal 提案与二阶段审计
  const auditEntry = await createAuditEntry({
    actor,
    action: "skill.bind.proposal",
    targetType: "proposal",
    targetId: "pending",
    detail: `提交智能体「${agent.name}」的技能绑定变更提案`,
    riskLevel: "medium",
    workspaceId,
    automationLevel: "L3",
    triggeredBy: "user",
  })

  try {
    const proposalId = `HEP-${Date.now()}`
    const proposalDbId = crypto.randomUUID()

    const skillNames = dbSkills.map((s) => s.name)

    const proposal = await prisma.harnessProposal.create({
      data: {
        id: proposalDbId,
        proposalId,
        workspaceId,
        title: `修改智能体「${agent.name}」的技能绑定`,
        severity: "medium",
        proposalType: "skill_binding",
        triggeredBy: "manual",
        triggerReason: ProposalTriggerReason.SKILL_BINDING_MANUAL,
        problemStatement: `智能体 ${agent.name} 需要重新绑定技能`,
        evidence: JSON.stringify(["用户在智能体编辑器中手动提交变更"]),
        proposedChange: {
          targetComponent: "工具接入",
          description: `将智能体「${agent.name}」的技能绑定修改为 ${skillNames.join(", ") || "无"}`,
          riskLevel: "medium",
          automationLevel: "L3",
          agentId: agent.id,
          skillBindings: finalSkillIds,
          affectedWorkflowRuns,
          orphanPendingBindingIds: pendingBindings.map((b) => b.id),
        },
        requiresHumanApproval: true,
        estimatedImpact: "更新智能体可用技能范围",
        affectedAgents: JSON.stringify([agent.id]),
        rollbackPlan: "一键恢复关联 Agent 至之前的 Harness 快照版本",
        status: "draft",
        previousSnapshot: {
          agentId: agent.id,
          bindSkills: JSON.parse(agent.bindSkills || "[]"),
          bindConnectors: JSON.parse(agent.bindConnectors || "[]"),
          harnessVersion: agent.harnessVersion,
          pendingSkillBindings: pendingBindings.map((b) => ({
            id: b.id,
            skillId: b.skillId,
            approvalCheckpointId: b.approvalCheckpointId,
            createdAt: b.createdAt.toISOString(),
          })),
        },
      },
    })

    // 4. 创建人工审批检查点
    const checkpointId = `acp-${crypto.randomUUID()}`
    await createApprovalCheckpoint({
      checkpointId,
      proposalId: proposal.id,
      workspaceId: proposal.workspaceId,
      triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
      riskLevel: "medium",
      automationLevel: "L3",
      actionSummary: `修改智能体技能绑定待审批：${proposal.title}`,
      inputSnapshot: {
        proposalId: proposal.id,
        agentId: agent.id,
        proposedSkills: finalSkillIds,
        checkpointId,
      },
      policySnapshotVersion: agent.harnessVersion || "1.0.0",
      expiresAt: new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS),
      creator: actor,
    } as Parameters<typeof createApprovalCheckpoint>[0])

    // v3.44.08-dev: 同步创建 pending SkillBinding 记录
    // v3.44.09-dev 修复：addedSkillIds 可能包含已存在 SkillBinding 行的技能，
    //   例如 (a) 之前提案仍未审批的 pending 行，(b) 之前审批被拒的 rejected 行。
    //   原实现直接 createMany 会触发 @@unique([agentId, skillId]) 唯一约束失败。
    //   修复：按既有行的 approvalStatus 分流——
    //     - 无既有行 → createMany 新 pending 行
    //     - 既有 rejected 行 → 复用该行重新激活为 pending（更新 checkpointId）
    //     - 既有 pending 行 → 保持不动（该技能已在审批中，避免重复插入）
    //     - 既有 approved 行 → 跳过（已绑定，防御性处理）
    const addedSkillIds = finalSkillIds.filter(
      (skillId) => !currentBoundIds.includes(skillId),
    )
    const removedSkillIds = Array.from(
      new Set([
        ...currentBoundIds.filter((skillId) => !finalSkillIds.includes(skillId)),
        ...pendingSkillIds.filter((skillId) => !finalSkillIds.includes(skillId)),
      ]),
    )

    const existingBindings = addedSkillIds.length
      ? await prisma.skillBinding.findMany({
          where: { agentId, skillId: { in: addedSkillIds }, workspaceId },
          select: { id: true, skillId: true, approvalStatus: true },
        })
      : []
    const existingBySkillId = new Map(existingBindings.map((b) => [b.skillId, b]))

    const trulyAddedSkillIds = addedSkillIds.filter(
      (skillId) => !existingBySkillId.has(skillId),
    )
    const reactivateSkillIds = addedSkillIds.filter(
      (skillId) => existingBySkillId.get(skillId)?.approvalStatus === "rejected",
    )
    const effectiveAddedCount = trulyAddedSkillIds.length + reactivateSkillIds.length

    if (trulyAddedSkillIds.length > 0) {
      await prisma.skillBinding.createMany({
        data: trulyAddedSkillIds.map((skillId) => ({
          id: crypto.randomUUID(),
          workspaceId,
          agentId,
          skillId,
          approvalStatus: "pending",
          approvalCheckpointId: checkpointId,
        })),
      })
    }
    if (reactivateSkillIds.length > 0) {
      await prisma.skillBinding.updateMany({
        where: {
          id: {
            in: reactivateSkillIds.map((skillId) => existingBySkillId.get(skillId)!.id),
          },
        },
        data: { approvalStatus: "pending", approvalCheckpointId: checkpointId },
      })
    }
    if (removedSkillIds.length > 0) {
      const existingRemovableBindings = await prisma.skillBinding.findMany({
        where: { agentId, skillId: { in: removedSkillIds }, workspaceId },
        select: { id: true, skillId: true },
      })
      if (existingRemovableBindings.length > 0) {
        await prisma.skillBinding.updateMany({
          where: { id: { in: existingRemovableBindings.map((b) => b.id) } },
          data: { approvalStatus: "rejected", approvedBy: actor },
        })
      }
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `提案已创建：${proposal.id}，含 ${effectiveAddedCount} 个新增绑定、${removedSkillIds.length} 个移除绑定`,
    })

    return {
      ok: true,
      data: {
        proposalId: proposal.proposalId,
        affectedWorkflowRuns,
        orphanPendingBindingCount: pendingBindings.length,
        addedCount: effectiveAddedCount,
        removedCount: removedSkillIds.length,
      },
    }
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err)
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: errMessage,
    })
    return {
      ok: false,
      response: ApiResponse.error(`提交绑定变更提案失败: ${errMessage}`, 500),
    }
  }
}
