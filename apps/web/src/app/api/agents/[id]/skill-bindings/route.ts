import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import type { RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import type { CreateApprovalCheckpointInput } from "@/lib/server/approval"
import { SkillBindingService } from "@/lib/server/skill-binding-service"
import { ApprovalTriggerReason, ProposalTriggerReason } from "@orrix/agent-os/event-contracts"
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
  let body: { skillBindings?: unknown } = {}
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

  // P1-1 修复（2026-07-13）：扫描当前 agent 下所有"未决状态"的 SkillBinding。
  // 设计依据：审查报告 §六 P1-1 ——
  //   用户先 POST 单独绑了一个 L4 Skill（pending），随后用 PUT 改绑另外的 Skill。
  //   由于 PUT 的 addedSkillIds / removedSkillIds 仅基于 currentBoundIds（来自 Agent.bindSkills JSON），
  //   而 pending binding 不在 JSON 数组中，提案管理不到它，会形成"幽灵 binding"。
  //
  // 修复：扫描 SkillBinding 表所有未决（pending）记录，一并纳入"removed"路径，
  //       让审批回滚时幽灵 binding 也会被标 rejected。
  //       同时记录 affectedWorkflowRuns 供回滚时定位 in-flight 任务。
  const pendingBindings = await prisma.skillBinding.findMany({
    where: {
      agentId,
      workspaceId: ctx.workspaceId,
      approvalStatus: "pending",
    },
    select: { id: true, skillId: true, approvalCheckpointId: true, createdAt: true },
  })
  const pendingSkillIds = pendingBindings.map((b) => b.skillId)

  // in-flight WorkflowRun：查找当前 agent 下正在执行且引用了待变更 skill 的运行。
  //   设计依据：in-flight run 的 executeSkillNode 仍按旧 binding 继续执行，
  //   审批激活新 binding 后双源真相窗口被打破。记录到 proposal.affectedWorkflowRuns 供审批页提示。
  let affectedWorkflowRuns: string[] = []
  try {
    const inFlightRuns = await prisma.workflowRun.findMany({
      where: {
        agentId,
        workspaceId: ctx.workspaceId,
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
          // P1-1 修复：把 in-flight 运行 ID 与幽灵 pending binding 一起打包进提案。
          // 审批页与回滚脚本可据此提示用户。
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
          // P1-1 修复：保存完整的 pending binding 快照（含 checkpointId），
          // 供审批拒绝时回滚 —— 把 pending 状态恢复为 approved 或保留 pending。
          pendingSkillBindings: pendingBindings.map((b) => ({
            id: b.id,
            skillId: b.skillId,
            approvalCheckpointId: b.approvalCheckpointId,
            createdAt: b.createdAt.toISOString(),
          })),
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
      triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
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
    } as CreateApprovalCheckpointInput)

    // v3.44.08-dev: 同步创建 pending SkillBinding 记录，供审批通过后批量激活
    // 新增的绑定 → pending；移除的不建记录（已在 Agent.bindSkills 中被删除）
    const addedSkillIds = finalSkillIds.filter(
      (skillId) => !currentBoundIds.includes(skillId),
    )
    // P1-1 修复：removedSkillIds 同时包含 "Agent.bindSkills 中存在但不在新提案中"
    //   以及 "SkillBinding 表中 pending 但不在新提案中"（幽灵 binding）。
    //   否则 pending 状态的 binding 会被提案管理不到，形成幽灵记录。
    const removedSkillIds = Array.from(
      new Set([
        ...currentBoundIds.filter((skillId) => !finalSkillIds.includes(skillId)),
        ...pendingSkillIds.filter((skillId) => !finalSkillIds.includes(skillId)),
      ]),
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

    // P1-1 修复：返回 affectedWorkflowRuns + 幽灵 binding 数量供前端审批页提示。
    return ApiResponse.ok({
      proposalId: proposal.proposalId,
      affectedWorkflowRuns,
      orphanPendingBindingCount: pendingBindings.length,
      addedCount: addedSkillIds.length,
      removedCount: removedSkillIds.length,
    })

  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: errorMessage
    })
    return ApiResponse.error(`提交绑定变更提案失败: ${errorMessage}`, 500)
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
