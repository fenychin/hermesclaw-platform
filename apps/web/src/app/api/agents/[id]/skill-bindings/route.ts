import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import type { RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { SkillBindingService } from "@/lib/server/skill-binding-service"
import crypto from "crypto"

export const PUT = withRBAC<{ params: Promise<{ id: string }> }>(async (request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
  const { id: agentId } = await routeContext.params
  const actor = await actorFromSession()

  // 1. 验证 Agent 存在性
  const agent = await prisma.agent.findUnique({
    where: { id: agentId, workspaceId: ctx.workspaceId }
  })
  if (!agent) {
    return ApiResponse.error("智能体不存在", 404)
  }

  // 2. 验证并解析 body
  let body: any = {}
  try {
    body = await request.json()
  } catch {
    return ApiResponse.error("请求体解析失败", 400)
  }

  const patches = body.skillBindings
  if (!Array.isArray(patches)) {
    return ApiResponse.error("参数 'skillBindings' 必须是数组", 400)
  }

  // 计算出更新后的全量绑定列表
  let currentBoundIds: string[] = []
  try {
    currentBoundIds = JSON.parse(agent.bindSkills || "[]")
  } catch {}
  
  const boundSet = new Set<string>(currentBoundIds)
  
  for (const patch of patches) {
    if (typeof patch !== "object" || !patch.skillId) {
      return ApiResponse.error("绑定配置格式错误", 400)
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
      workspaceId: ctx.workspaceId
    }
  })
  
  // 3. 创建 HarnessProposal 提案与二阶段审计
  const auditEntry = await createAuditEntry({
    actor,
    action: "skill.bind.proposal",
    targetType: "proposal",
    targetId: "pending",
    detail: `提交智能体「${agent.name}」的技能绑定变更提案`,
    riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    automationLevel: "L3",
    triggeredBy: "user"
  })

  try {
    const proposalId = `HEP-${Date.now()}`
    const proposalDbId = crypto.randomUUID()

    // 查找将要绑定的技能显示名称，用于显示
    const skillNames = dbSkills.map(s => s.name)

    const proposal = await prisma.harnessProposal.create({
      data: {
        id: proposalDbId,
        proposalId,
        workspaceId: ctx.workspaceId,
        title: `修改智能体「${agent.name}」的技能绑定`,
        severity: "medium",
        proposalType: "skill_binding",
        triggeredBy: "manual",
        triggerReason: "用户手动调整技能绑定",
        problemStatement: `智能体 ${agent.name} 需要重新绑定技能`,
        evidence: JSON.stringify(["用户在智能体编辑器中手动提交变更"]),
        proposedChange: {
          targetComponent: "工具接入",
          description: `将智能体「${agent.name}」的技能绑定修改为 ${skillNames.join(", ") || "无"}`,
          riskLevel: "medium",
          automationLevel: "L3",
          agentId: agent.id,
          skillBindings: finalSkillIds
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
          harnessVersion: agent.harnessVersion
        }
      }
    })

    // 4. 创建人工审批检查点
    const { createApprovalCheckpoint, PROPOSAL_APPROVAL_EXPIRY_MS } = await import('@/lib/server/approval')
    const checkpointId = `acp-${crypto.randomUUID()}`
    await createApprovalCheckpoint({
      checkpointId,
      proposalId: proposal.id,
      workspaceId: proposal.workspaceId,
      triggerReason: 'manual.escalation',
      riskLevel: 'medium',
      automationLevel: 'L3',
      actionSummary: `修改智能体技能绑定待审批：${proposal.title}`,
      inputSnapshot: {
        proposalId: proposal.id,
        agentId: agent.id,
        proposedSkills: finalSkillIds,
        checkpointId,
      },
      policySnapshotVersion: agent.harnessVersion || '1.0.0',
      expiresAt: new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS),
      creator: actor
    } as any)

    // v3.44.08-dev: 同步创建 pending SkillBinding 记录，供审批通过后批量激活
    // 新增的绑定 → pending；移除的不建记录（已在 Agent.bindSkills 中被删除）
    const addedSkillIds = finalSkillIds.filter(
      (skillId) => !currentBoundIds.includes(skillId),
    )
    const removedSkillIds = currentBoundIds.filter(
      (skillId) => !finalSkillIds.includes(skillId),
    )
    // 新增绑定：建 pending 记录，关联 checkpointId
    if (addedSkillIds.length > 0) {
      await prisma.skillBinding.createMany({
        data: addedSkillIds.map((skillId) => ({
          id: crypto.randomUUID(),
          workspaceId: ctx.workspaceId,
          agentId,
          skillId,
          approvalStatus: 'pending',
          approvalCheckpointId: checkpointId,
        })),
      })
    }
    // 移除的绑定：建 rejected 记录（保留审计轨迹）
    if (removedSkillIds.length > 0) {
      // 找出这些 skill 对应的既有 SkillBinding，标记为 rejected
      const existingRemovableBindings = await prisma.skillBinding.findMany({
        where: { agentId, skillId: { in: removedSkillIds }, workspaceId: ctx.workspaceId },
        select: { id: true, skillId: true },
      })
      if (existingRemovableBindings.length > 0) {
        await prisma.skillBinding.updateMany({
          where: { id: { in: existingRemovableBindings.map((b) => b.id) } },
          data: { approvalStatus: 'rejected', approvedBy: actor },
        })
      }
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `提案已创建：${proposal.id}，含 ${addedSkillIds.length} 个新增绑定、${removedSkillIds.length} 个移除绑定`
    })

    return ApiResponse.ok({ proposalId: proposal.proposalId })

  } catch (err: any) {
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: err.message
    })
    return ApiResponse.error(`提交绑定变更提案失败: ${err.message}`, 500)
  }
}, "MEMBER")

// 兼容 PATCH 请求
export const PATCH = PUT

/**
 * GET /api/agents/[id]/skill-bindings —— 查询 Agent 已绑定的 Skill 列表
 */
export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (_request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
    try {
      const { id: agentId } = await routeContext.params
      const bindings = await SkillBindingService.listBindingsByAgent(
        agentId,
        ctx.workspaceId,
      )
      return ApiResponse.ok(bindings)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "查询 Skill 绑定列表失败",
        500,
      )
    }
  },
  "VIEWER",
)

/**
 * POST /api/agents/[id]/skill-bindings —— 绑定单个 Skill 到 Agent
 *
 * 治理流程（AGENTS.md §6.5）：
 * - skill.automationLevel=L4 → 创建 ApprovalCheckpoint（riskLevel: high）
 * - 写 AuditLog（skill.binding.created），顶层绑定 workflowRunId
 * - 失败回滚：deleteMany SkillBinding + 写 skill.binding.rollback
 *
 * Body: { skillId: string, workflowRunId?: string }
 */
export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
    try {
      const { id: agentId } = await routeContext.params
      const actor = await actorFromSession()

      let body: { skillId?: string; workflowRunId?: string } = {}
      try {
        body = await request.json()
      } catch {
        return ApiResponse.apiError("请求体解析失败", 400)
      }

      if (!body.skillId || typeof body.skillId !== "string") {
        return ApiResponse.apiError("参数 'skillId' 必须为非空字符串", 400)
      }

      const result = await SkillBindingService.createBinding({
        agentId,
        skillId: body.skillId,
        workspaceId: ctx.workspaceId,
        actor,
        workflowRunId: body.workflowRunId,
      })

      return ApiResponse.ok(result)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "Skill 绑定失败",
        500,
      )
    }
  },
  "MEMBER",
)

/**
 * DELETE /api/agents/[id]/skill-bindings?bindingId=xxx —— 解绑 Skill
 */
export const DELETE = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteContext<{ id: string }>) => {
    try {
      const { id: agentId } = await routeContext.params
      const actor = await actorFromSession()
      const url = new URL(request.url)
      const bindingId = url.searchParams.get("bindingId")

      if (!bindingId) {
        return ApiResponse.apiError("参数 'bindingId' 必填", 400)
      }

      const result = await SkillBindingService.deleteBinding(
        bindingId,
        ctx.workspaceId,
        actor,
      )
      return ApiResponse.ok(result)
    } catch (error) {
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "Skill 解绑失败",
        500,
      )
    }
  },
  "MEMBER",
)
