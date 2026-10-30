import { prisma } from "@/lib/prisma"; import { logger } from '@/lib/logger'
import { stringifyJsonField } from "@/lib/api-utils"; import { withRBAC } from '@/lib/server/api-handler'
import { ApiResponse } from '@/lib/server/api-response'
import { AgentCreateSchema, validateBody } from "@/lib/server/validators"
import { ForbiddenError, requireWritable } from "@/lib/workspace"
import type { WorkspaceContext } from "@/lib/workspace"
import type { Prisma } from "@/generated/prisma-v3/client"
import { serializeAgent } from "@/lib/server/agent-serializer"; import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { groupAgents } from "@/lib/agent-taxonomy"; import type { TaxonomyAgentInput } from "@/lib/agent-taxonomy"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createAgentFromWizard, AgentWizardServiceError } from "@/lib/server/agent-wizard-service"
import { randomUUID } from "crypto"

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(req.url); const status = searchParams.get('status')
    const page = parseInt(searchParams.get('page') || '1', 10); const limit = parseInt(searchParams.get('limit') || '20', 10)
    const skillId = searchParams.get('skillId')
    // scope=visible（2026-10-29 编排重构）：@提及等对话入口的可见性过滤 ——
    // demo 演示数据、未安装行业的其他包智能体不出现，并附带简短中英文短名（shortName）。
    // 分类口径与 /api/brain/agents 分组管道共用 lib/agent-taxonomy 单一事实源。
    // 该 scope 面向完整编排视图，解除默认 limit=20 截断。
    const scope = searchParams.get('scope'); const effectiveLimit = scope === 'visible' ? 500 : limit
    const whereClause: Prisma.AgentWhereInput = { workspaceId: ctx.workspaceId }; if (status) whereClause.status = status

    // 按 skillId 过滤：通过 SkillBinding 关联表查找已绑定该技能的 Agent
    let pendingProposalCount = 0
    let unapprovedAgentCount = 0
    if (skillId) {
      const bindings = await prisma.skillBinding.findMany({
        where: { skillId, workspaceId: ctx.workspaceId },
        select: { agentId: true },
      })
      const agentIds = bindings.map((b: { agentId: string }) => b.agentId)

      // P0-5 修复（2026-07-07）：返回三种绑定状态数据供前端区分展示。
      // 设计依据：AGENTS.md §4.1 SkillBinding 是 Harness Runtime 治理对象；
      //           §4.2 SkillBinding 是可进化对象（可经提案审批生效）；
      //           §5.4 所有提案须经审批与灰度机制生效。
      // 三种状态：
      //   1. 已正式绑定（agents）：SkillBinding 表记录，走完审批闭环
      //   2. 待审批（pendingProposalCount）：HarnessProposal status=pending + proposalType=skill_binding
      //   3. 已挂载未走审批（unapprovedAgentCount）：Agent.bindSkills JSON 引用但 SkillBinding 表为空
      //      （P0-2 关闭绕过路径后此情况应减少，但历史数据可能存在）
      const [pendingProposals, allAgentsWithBindSkills] = await Promise.all([
        prisma.harnessProposal.count({
          where: {
            targetSkillId: skillId,
            workspaceId: ctx.workspaceId,
            status: 'pending',
            proposalType: 'skill_binding',
          },
        }),
        prisma.agent.findMany({
          where: { workspaceId: ctx.workspaceId },
          select: { id: true, bindSkills: true },
        }),
      ])
      pendingProposalCount = pendingProposals
      // 找出 bindSkills JSON 引用此 skill 但不在 SkillBinding 表中的 Agent
      const boundAgentIdSet = new Set(agentIds)
      unapprovedAgentCount = allAgentsWithBindSkills.filter((a) => {
        try {
          const bindSkills = JSON.parse(a.bindSkills || '[]')
          if (!Array.isArray(bindSkills)) return false
          return bindSkills.includes(skillId) && !boundAgentIdSet.has(a.id)
        } catch {
          return false
        }
      }).length

      if (agentIds.length === 0) {
        return ApiResponse.ok({
          agents: [],
          pendingProposalCount,
          unapprovedAgentCount,
        })
      }
      whereClause.id = { in: agentIds }
    }

    const agents = await prisma.agent.findMany({ where: whereClause, skip: (page - 1) * effectiveLimit, take: effectiveLimit, orderBy: { createdAt: "desc" } })
    const completedRuns = await prisma.workflowRun.groupBy({ by: ['agentId'], where: { workspaceId: ctx.workspaceId, status: 'completed', agentId: { in: agents.map((a) => a.id) } }, _count: { id: true } })
    const completedCountMap = new Map(completedRuns.map((r) => [r.agentId, r._count.id]))
    const data = agents.map((agent) => {
      let skillCount = 0, connectorCount = 0, tags: string[] = []
      try { const s = JSON.parse(agent.bindSkills || '[]'); skillCount = Array.isArray(s) ? s.length : 0; tags = Array.isArray(s) ? s : [] } catch {}
      try { connectorCount = JSON.parse(agent.bindConnectors || '[]').length } catch {}
      return { ...serializeAgent(agent as unknown as Record<string, unknown>), tags, skillCount, connectorCount, taskCount: completedCountMap.get(agent.id) || 0, lastActiveAt: agent.lastActive }
    })
    // P0-5：skillId 查询时返回三种绑定状态数据；scope=visible 时返回编排可见子集
    let result: unknown[] = data
    if (scope === 'visible') {
      const installations = await prisma.industryPackInstallation.findMany({
        where: { workspaceId: ctx.workspaceId, status: 'installed' },
        select: { packId: true },
      })
      result = groupAgents(data as unknown as TaxonomyAgentInput[], installations.map((p) => p.packId)).visible
    }
    return ApiResponse.ok({
      agents: result,
      ...(skillId ? { pendingProposalCount, unapprovedAgentCount } : {}),
    })
  } catch (error) { logger.error('GET /api/agents: 失败', { error: error instanceof Error ? error.message : '未知错误' }); return ApiResponse.apiError("服务器内部错误", 500) }
}, 'VIEWER')

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    requireWritable(ctx.role); const rawBody = await req.json()
    const parsed = validateBody(rawBody, AgentCreateSchema)
    if (parsed instanceof Response) return parsed; const body = parsed
    const actor = await actorFromSession()
    // P0-13 修复：创建智能体须经 checkAutomationGate 门禁
    const traceId = `trace-${randomUUID()}`
    const gate = await checkAutomationGate({
      automationLevel: (body.automationLevel as string) ?? "L2",
      riskLevel: "medium",
      confirmed: (rawBody as { confirm?: boolean }).confirm === true,
      actionName: "创建智能体",
    })
    if (!gate.ok) {
      await writeAuditLog({
        actor,
        action: "agent.create.gate.blocked",
        targetType: "agent",
        targetId: "pending",
        detail: `创建智能体被 checkAutomationGate 拦截: name=${body.name}, level=${gate.level ?? "unknown"}`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        traceId,
      }).catch(() => {})
      return gate.response
    }
    // traceId 已在 L98 预生成（P0-13 + B1 共用），此处不再重复声明
    let pendingAuditEntry: { auditId: string; ok: boolean } | null = null

    try {
      // B1 修复（2026-07-19）：复用孤岛版 agent-wizard-service 的完整治理链路
      // —— 通过 createAgentFromWizard 建立 HarnessSnapshot + ApprovalCheckpoint + Canary + WorkflowRun + ExecutionEvent + ActionReceipt + ExecutionSummary
      // —— 然后用落地版 Wizard 的精细字段（name/role/description/category/bindConnectors/memoryPermission/canDo/cannotDo）覆盖 update
      // —— 治理链路与字段完整性两全
      const wizardResult = await createAgentFromWizard({
        goal: body.description || body.name,
        selectedSkillIds: Array.isArray(body.bindSkills) ? body.bindSkills : [],
        humanGates: Array.isArray(body.cannotDo) ? body.cannotDo : [],
        workspaceId: ctx.workspaceId,
        industryId: (body as { industryId?: string }).industryId ?? "default",
        requestedBy: actor,
      })

      // 用落地版精细字段覆盖 wizard 创建的 agent
      const [agent] = await prisma.$transaction([
        prisma.agent.update({
          where: { id: wizardResult.agentId },
          data: {
            name: body.name,
            role: body.role,
            description: body.description,
            status: body.status,
            source: body.source,
            category: stringifyJsonField(body.category),
            bindConnectors: stringifyJsonField(body.bindConnectors),
            memoryPermission: body.memoryPermission,
            automationLevel: body.automationLevel,
            canDo: stringifyJsonField(body.canDo),
            cannotDo: stringifyJsonField(body.cannotDo),
            statsJson: stringifyJsonField(body.statsJson),
            lastActive: body.lastActive,
            // v3.44.10-dev：创建时持久化 HarnessConfig（HarnessConfig 形状，与
            // harness-config-propose 提案 after / HarnessEnginePanel 读取形状一致）。
            // 修复悬空字段：原实现 buildHarnessBundle 仅用于建 Workflow，harnessConfigJson
            // 无任何写入来源，Harness 版本 tab 显示的「评估窗口 15 / KPI 阈值」等从未入库。
            harnessConfigJson: stringifyJsonField({
              currentVersion: "1.0.0",
              evolutionEnabled: true,
              evaluationWindow: 15,
              evaluationWindowUnit: "tasks",
              kpiDeviationThresholds: { degradation: -0.12, breakthrough: 0.15 },
              autoMemoryPatch: { shortTerm: true, midTerm: false, longTerm: false },
              proposalTriggers: ["kpi_degradation", "failure_pattern", "human_override_spike", "kpi_breakthrough"],
              maxAutoLevelUpgrade: "L3",
              requireApprovalFor: ["upgrade_automation_level", "update_automationGate", "longTerm_memory_write"],
            }),
          },
        }),
      ])

      // B13 修复：合并审计 — agent.create 单次二阶段审计（wizard 内部已写 AGENT_CREATED，无需重复 agent.created）
      const auditEntry = await createAuditEntry({
        actor,
        action: "agent.create",
        targetType: "agent",
        targetId: wizardResult.agentId,
        detail: `创建智能体: ${body.name}（治理链路：snapshot=${wizardResult.harnessId}, canary=${wizardResult.canaryStatus}）`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        automationLevel: body.automationLevel,
        triggeredBy: "user",
        traceId: wizardResult.auditTraceId,
        contextSnapshot: {
          name: body.name,
          role: body.role,
          automationLevel: body.automationLevel,
          bindSkills: body.bindSkills,
          bindConnectors: body.bindConnectors,
          harnessId: wizardResult.harnessId,
          workflowRunId: wizardResult.workflowRunId,
          canaryStatus: wizardResult.canaryStatus,
        },
      })
      pendingAuditEntry = auditEntry

      if (auditEntry.ok) {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: "success",
          detail: `成功创建智能体: ${body.name}`,
        })
      }

      return ApiResponse.ok({
        agent: serializeAgent(agent as unknown as Record<string, unknown>),
        governance: {
          harnessId: wizardResult.harnessId,
          workflowRunId: wizardResult.workflowRunId,
          canaryStatus: wizardResult.canaryStatus,
          approvalRequired: wizardResult.approvalRequired,
          approvalCheckpointId: wizardResult.approvalCheckpointId,
          auditTraceId: wizardResult.auditTraceId,
        },
      })
    } catch (err) {
      // wizard 失败时补写 failed 审计（targetId 用 pending 占位）
      if (!pendingAuditEntry) {
        await writeAuditLog({
          actor,
          action: "agent.create.failed",
          targetType: "agent",
          targetId: "pending",
          detail: `Wizard 治理链路创建失败: ${err instanceof Error ? err.message : "未知错误"}`,
          riskLevel: "high",
          workspaceId: ctx.workspaceId,
          traceId,
        }).catch(() => {})
      }
      if (err instanceof AgentWizardServiceError) {
        return err.response ?? ApiResponse.apiError(err.message, err.httpStatus)
      }
      throw err
    }
  } catch (error) { if (error instanceof ForbiddenError) return ApiResponse.apiError(error.message, 403, 'FORBIDDEN'); logger.error('POST /api/agents: 失败', { error: error instanceof Error ? error.message : '未知错误' }); return ApiResponse.apiError("服务器内部错误", 500) }
}, 'MEMBER')
