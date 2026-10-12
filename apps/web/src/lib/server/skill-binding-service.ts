/**
 * SkillBinding 业务逻辑服务层
 *
 * —— 管理 Agent ↔ Skill 绑定关系，含 L4 审批门禁、审计与回滚。
 * —— 符合 AGENTS.md §2.1（Hermes 拥有 SkillBinding 解释权）、§4.1（Harness 治理对象）、
 *    §6.5（审批防线）、§5.2（L4 自动化等级）。
 *
 * UIRR 结论：✅ 复用 L2 SkillBinding 治理对象 + L5 approval.ts；
 *           🆕 自研单条直接绑定 + 解绑 + 失败回滚审计（现有 PUT 走全量提案流程，不适用单条操作）。
 */
import { prisma } from "@/lib/prisma"
import crypto from "crypto"
import { writeAuditLog } from "./audit"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"
import type { Prisma, PrismaClient } from "@/generated/prisma-v3/client"
import type { CreateApprovalCheckpointInput } from "./approval"

// ==============================
// 常量
// ==============================

/**
 * P1-2 修复（2026-07-13）：以 SkillBinding 表为真相源，重建 Skill.usedByAgents。
 *
 * 背景：旧实现下 Skill.usedByAgents JSON 字段仅在 createSkillRecord 时被设为 "[]"，
 *       之后所有 SkillBindingService.createBinding / deleteBinding 都不更新该字段，
 *       导致 Skill 表与 SkillBinding 表长期不一致。deleteSkillRecord 基于
 *       usedByAgents 判定"是否被引用"会误判（审查报告 §六 P1-2）。
 *
 * 修复：在 createBinding / deleteBinding 路径上事务后调用本函数，
 *       用 SkillBinding 表 groupBy 重建 usedByAgents JSON 数组。
 *       与 harness-proposal-service.ts:208-225 同模式（已就绪）。
 *
 * @param skillId 要同步的 Skill ID
 * @param txOrPrisma 可选事务客户端；不传则用全局 prisma
 */
export async function syncSkillUsedByAgents(
  skillId: string,
  txOrPrisma?: PrismaClient | Prisma.TransactionClient,
): Promise<void> {
  const client = txOrPrisma || prisma
  const allBindings = await client.skillBinding.findMany({
    where: { skillId, approvalStatus: "approved" },
    select: { agentId: true },
  })
  // 去重 + 排序（保证稳定输出，便于调试）
  const usedByAgents = Array.from(new Set(allBindings.map((b) => b.agentId))).sort()
  await client.skill.update({
    where: { id: skillId },
    data: { usedByAgents: JSON.stringify(usedByAgents) },
  })
}

/** L4 自动化等级：绑定此类 Skill 必须人工审批（AGENTS.md §5.2） */
export const L4_AUTOMATION_LEVEL = "L4"

/** 审批检查点有效期：24 小时（AGENTS.md §3.5 高危动作默认 24h） */
export const SKILL_BINDING_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000

// ==============================
// 类型
// ==============================

export interface CreateSkillBindingInput {
  agentId: string
  skillId: string
  workspaceId: string
  actor: string
  /** 触发此绑定的工作流运行 ID（用于审计追溯） */
  workflowRunId?: string
}

export interface CreateSkillBindingResult {
  bindingId: string
  agentId: string
  skillId: string
  /** 审计日志关联的 traceId（UUID） */
  auditTraceId: string
  /** 若 skill.automationLevel=L4，创建的审批检查点 ID（acp- 前缀）；否则为 null */
  approvalCheckpointId: string | null
  /** 审批状态：pending_approval 表示已创建审批点但绑定尚未生效 */
  approvalStatus: "none" | "pending_approval"
}

export interface DeleteSkillBindingResult {
  bindingId: string
  auditTraceId: string
}

// ==============================
// 核心服务
// ==============================

export class SkillBindingService {
  /**
   * 绑定 Skill 到 Agent
   *
   * 治理流程（AGENTS.md §6.5 审批防线）：
   * 1. 校验 Agent + Skill 存在且同 workspace
   * 2. 幂等检查：已存在绑定则直接返回
   * 3. skill.automationLevel=L4 → 创建 ApprovalCheckpoint（riskLevel: high, automationLevel: L2）
   * 4. 创建 SkillBinding 记录
   * 5. 同步更新 Agent.bindSkills JSON 数组（向后兼容）
   * 6. 写 AuditLog（skill.binding.created），顶层绑定 workflowRunId
   * 7. 失败时回滚：deleteMany SkillBinding，写 AuditLog（skill.binding.rollback）
   *
   * @returns 绑定结果（含 auditTraceId + 审批信息）
   */
  static async createBinding(
    input: CreateSkillBindingInput,
  ): Promise<CreateSkillBindingResult> {
    const { agentId, skillId, workspaceId, actor, workflowRunId } = input
    const auditTraceId = crypto.randomUUID()

    // 1. 校验 Agent + Skill 存在且同 workspace
    const [agent, skill] = await Promise.all([
      prisma.agent.findUnique({
        where: { id: agentId },
        select: { id: true, workspaceId: true, name: true, bindSkills: true },
      }),
      prisma.skill.findUnique({
        where: { id: skillId },
        select: {
          id: true,
          workspaceId: true,
          name: true,
          automationLevel: true,
          version: true,
        },
      }),
    ])

    if (!agent) {
      throw new Error(`Agent 不存在: ${agentId}`)
    }
    if (agent.workspaceId !== workspaceId) {
      throw new Error("Agent 不属于当前 workspace（跨租户访问被拒绝）")
    }
    if (!skill) {
      throw new Error(`Skill 不存在: ${skillId}`)
    }
    if (skill.workspaceId !== workspaceId) {
      throw new Error("Skill 不属于当前 workspace（跨租户访问被拒绝）")
    }

    // 2. 幂等检查：已存在绑定则直接返回
    const existing = await prisma.skillBinding.findUnique({
      where: { agentId_skillId: { agentId, skillId } },
    })
    if (existing) {
      return {
        bindingId: existing.id,
        agentId,
        skillId,
        auditTraceId,
        approvalCheckpointId: null,
        approvalStatus: "none",
      }
    }

    // 3. L4 自动化等级 → 创建 ApprovalCheckpoint（fail-closed：创建失败则拒绝绑定）
    let approvalCheckpointId: string | null = null
    let approvalStatus: "none" | "pending_approval" = "none"
    /** L4 绑定的行级状态：pending 不可调度，approved 才可执行 */
    let bindingApprovalStatus: "approved" | "pending" = "approved"

    if (skill.automationLevel === L4_AUTOMATION_LEVEL) {
      approvalCheckpointId = `acp-${crypto.randomUUID()}`
      approvalStatus = "pending_approval"
      bindingApprovalStatus = "pending"

      // fail-closed：审批点创建失败必须拒绝绑定，禁止静默降级为非 L4（AGENTS.md §6.5）
      const { createApprovalCheckpoint } = await import("./approval")
      await createApprovalCheckpoint({
        checkpointId: approvalCheckpointId,
        workspaceId,
        workflowRunId,
        triggerReason: ApprovalTriggerReason.SKILL_BINDING_L4_APPROVAL,
        riskLevel: "high",
        automationLevel: "L2",
        actionSummary: `L4 Skill 绑定审批：${skill.name} → Agent ${agent.name}`,
        inputSnapshot: {
          agentId,
          skillId,
          skillName: skill.name,
          skillVersion: skill.version,
          automationLevel: skill.automationLevel,
          auditTraceId,
        },
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + SKILL_BINDING_APPROVAL_EXPIRY_MS),
        creator: actor,
      } as CreateApprovalCheckpointInput, {
        writeAuditLog: async (auditInput) => {
          await writeAuditLog(auditInput)
        },
      })
    }

    // 4. 创建 SkillBinding 记录（L4 → pending，非 L4 → approved；带失败回滚）
    // P2-2 修复（2026-07-19）：从 Skill 表同步 B17 治理元数据字段
    //   旧实现仅传 id/workspaceId/agentId/skillId/approvalStatus/approvalCheckpointId，
    //   导致 B17 字段 version/orderId/automationLevel 全部走默认值（version="1.0.0"/orderId=0/automationLevel="L2"）
    //   新实现：从 Skill 表读取 version 与 automationLevel，orderId 取该 agent 已有 binding 的 max+1
    const bindingId = crypto.randomUUID()
    try {
      await prisma.$transaction(async (tx) => {
        // 计算下一个 orderId（DAG 编排顺序号）
        // 该 agent 已有的 approved/pending 绑定中最大的 orderId + 1
        const existingBindings = await tx.skillBinding.findMany({
          where: { agentId, workspaceId },
          select: { orderId: true },
          orderBy: { orderId: "desc" },
          take: 1,
        })
        const nextOrderId = (existingBindings[0]?.orderId ?? 0) + 1

        // 创建绑定记录（L4 绑定以 pending 状态创建，不可被调度执行）
        await tx.skillBinding.create({
          data: {
            id: bindingId,
            workspaceId,
            agentId,
            skillId,
            approvalStatus: bindingApprovalStatus,
            approvalCheckpointId,
            // P2-2 修复：从 Skill 表同步 version 与 automationLevel
            version: skill.version ?? "v1.0.0",
            automationLevel: skill.automationLevel ?? "L2",
            orderId: nextOrderId,
          },
        })

        // 同步更新 Agent.bindSkills JSON 数组（向后兼容旧代码读取）
        let currentBoundIds: string[] = []
        try {
          currentBoundIds = JSON.parse(agent.bindSkills || "[]")
        } catch {}
        if (!currentBoundIds.includes(skillId)) {
          currentBoundIds.push(skillId)
          await tx.agent.update({
            where: { id: agentId },
            data: { bindSkills: JSON.stringify(currentBoundIds) },
          })
        }
      })
    } catch (err) {
      // 失败回滚：deleteMany SkillBinding + 写 AuditLog skill.binding.rollback
      logger.error("[SkillBindingService] 绑定创建失败，执行回滚", {
        workspaceId,
        bindingId,
        auditTraceId,
        error: err instanceof Error ? err.message : String(err),
      })

      try {
        await prisma.skillBinding.deleteMany({
          where: { id: bindingId, workspaceId },
        })
      } catch (rollbackErr) {
        logger.error("[SkillBindingService] 回滚 deleteMany 失败", {
          bindingId,
          error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
        })
      }

      await writeAuditLog({
        actor,
        action: "skill.binding.rollback",
        targetType: "skill_binding",
        targetId: bindingId,
        detail: `Skill 绑定失败，已回滚 (agent: ${agentId}, skill: ${skillId})`,
        riskLevel: "medium",
        workspaceId,
        workflowRunId,
        traceId: auditTraceId,
        contextSnapshot: {
          agentId,
          skillId,
          error: err instanceof Error ? err.message : String(err),
        },
      }).catch(() => {})

      throw new Error(
        `Skill 绑定失败，已回滚: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    // P1-3 修复（2026-07-19）：移除 syncSkillUsedByAgents 调用
    //   旧实现：createBinding 后异步重建 Skill.usedByAgents JSON 字段
    //   问题：usedByAgents JSON 与 SkillBinding 表形成双源，存在同步窗口
    //   新实现：前端 SkillsCatalog 改用 POST /api/skills/batch-bindings 直接查 SkillBinding 表
    //         usedByAgents JSON 字段弃用，仅 rollback.ts 等历史路径保留写入作为缓存
    //   syncSkillUsedByAgents 函数定义保留（不删除），供 rollback.ts P0-4 修复路径继续使用

    // 5. 写审计日志 skill.binding.created
    await writeAuditLog({
      actor,
      action: "skill.binding.created",
      targetType: "skill_binding",
      targetId: bindingId,
      detail: `绑定 Skill「${skill.name}」到 Agent「${agent.name}」`,
      riskLevel: skill.automationLevel === L4_AUTOMATION_LEVEL ? "high" : "low",
      workspaceId,
      workflowRunId,
      traceId: auditTraceId,
      contextSnapshot: {
        agentId,
        skillId,
        skillName: skill.name,
        skillAutomationLevel: skill.automationLevel,
        approvalCheckpointId,
        approvalStatus,
      },
    }).catch((err: unknown) => {
      logger.warn("[SkillBindingService] 审计日志写入失败（不阻断主链路）", {
        workspaceId,
        auditTraceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      bindingId,
      agentId,
      skillId,
      auditTraceId,
      approvalCheckpointId,
      approvalStatus,
    }
  }

  /**
   * 解绑 Skill 从 Agent
   *
   * 治理流程：
   * 1. 校验绑定存在且同 workspace
   * 2. 删除 SkillBinding 记录
   * 3. 同步更新 Agent.bindSkills JSON 数组
   * 4. 写 AuditLog（skill.binding.deleted）
   *
   * @returns 解绑结果（含 auditTraceId）
   */
  static async deleteBinding(
    bindingId: string,
    workspaceId: string,
    actor: string,
    workflowRunId?: string,
  ): Promise<DeleteSkillBindingResult> {
    const auditTraceId = crypto.randomUUID()

    // 1. 校验绑定存在且同 workspace
    const binding = await prisma.skillBinding.findUnique({
      where: { id: bindingId },
    })

    if (!binding) {
      throw new Error(`SkillBinding 不存在: ${bindingId}`)
    }
    if (binding.workspaceId !== workspaceId) {
      throw new Error("SkillBinding 不属于当前 workspace（跨租户访问被拒绝）")
    }

    const { agentId, skillId } = binding

    // 2. 删除绑定 + 同步 Agent.bindSkills
    try {
      await prisma.$transaction(async (tx) => {
        await tx.skillBinding.delete({
          where: { id: bindingId },
        })

        // 同步更新 Agent.bindSkills JSON 数组
        const agent = await tx.agent.findUnique({
          where: { id: agentId },
          select: { bindSkills: true },
        })
        if (agent?.bindSkills) {
          let currentBoundIds: string[] = []
          try {
            currentBoundIds = JSON.parse(agent.bindSkills)
          } catch {}
          if (currentBoundIds.includes(skillId)) {
            currentBoundIds = currentBoundIds.filter((id) => id !== skillId)
            await tx.agent.update({
              where: { id: agentId },
              data: { bindSkills: JSON.stringify(currentBoundIds) },
            })
          }
        }
      })
    } catch (err) {
      logger.error("[SkillBindingService] 解绑失败", {
        workspaceId,
        bindingId,
        auditTraceId,
        error: err instanceof Error ? err.message : String(err),
      })
      throw new Error(
        `Skill 解绑失败: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    // P1-3 修复（2026-07-19）：移除 syncSkillUsedByAgents 调用（同 createBinding 路径）
    //   前端改用 /api/skills/batch-bindings 直查 SkillBinding 表，usedByAgents JSON 弃用

    // 3. 写审计日志 skill.binding.deleted
    await writeAuditLog({
      actor,
      action: "skill.binding.deleted",
      targetType: "skill_binding",
      targetId: bindingId,
      detail: `解绑 Skill（agent: ${agentId}, skill: ${skillId}）`,
      riskLevel: "low",
      workspaceId,
      workflowRunId,
      traceId: auditTraceId,
      contextSnapshot: {
        agentId,
        skillId,
      },
    }).catch((err: unknown) => {
      logger.warn("[SkillBindingService] 解绑审计日志写入失败（不阻断主链路）", {
        workspaceId,
        auditTraceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      bindingId,
      auditTraceId,
    }
  }

  /**
   * 查询 Agent 已绑定的 Skill 列表
   *
   * 包含 approvalStatus 字段，前端可区分 pending / approved / rejected。
   */
  static async listBindingsByAgent(agentId: string, workspaceId: string) {
    return prisma.skillBinding.findMany({
      where: { agentId, workspaceId },
      select: {
        id: true,
        agentId: true,
        skillId: true,
        approvalStatus: true,
        approvalCheckpointId: true,
        approvedAt: true,
        approvedBy: true,
        createdAt: true,
        updatedAt: true,
        skill: {
          select: {
            id: true,
            name: true,
            description: true,
            version: true,
            category: true,
            automationLevel: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    })
  }

  /**
   * 审批通过：将 pending 绑定恢复为可调度状态（v3.44.03-dev）。
   *
   * 复审要求：approved bindings must be recoverable to schedulable state。
   * 本方法在 ApprovalCheckpoint 审批通过后调用，将 SkillBinding 从 pending → approved。
   *
   * v3.00.07-beta 修复：同步更新 Agent.bindSkills JSON 数组（这是 agent detail page
   * 「技能绑定」Tab 的真实数据源）。原 bug：审批通过后 SkillBinding 表更新了，
   * 但 Agent.bindSkills 没刷，导致前端 agent 详情页仍显示「暂无绑定技能」。
   *
   * @param checkpointId L4 绑定创建时生成的 ApprovalCheckpoint ID（acp- 前缀）
   * @param approvedBy 审批人
   */
  static async approveBinding(checkpointId: string, approvedBy: string): Promise<{
    bindingId: string
    agentId: string
    skillId: string
    approvalStatus: string
  }> {
    const binding = await prisma.skillBinding.findFirst({
      where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
    })

    if (!binding) {
      throw new Error(`未找到 checkpointId=${checkpointId} 对应的 pending SkillBinding`)
    }

    await prisma.skillBinding.update({
      where: { id: binding.id },
      data: {
        approvalStatus: "approved",
        approvedAt: new Date(),
        approvedBy,
      },
    })

    // ── v3.00.07-beta 数据链补完：同步 Agent.bindSkills JSON 数组
    let boundSkillIds: string[] = []
    try {
      const agent = await prisma.agent.findUnique({
        where: { id: binding.agentId },
        select: { bindSkills: true },
      })
      if (agent?.bindSkills) {
        try { boundSkillIds = JSON.parse(agent.bindSkills) } catch { boundSkillIds = [] }
      }
      if (!boundSkillIds.includes(binding.skillId)) {
        boundSkillIds = [...boundSkillIds, binding.skillId]
      }
      await prisma.agent.update({
        where: { id: binding.agentId },
        data: { bindSkills: JSON.stringify(boundSkillIds) },
      })
    } catch (syncErr) {
      // Agent.bindSkills 同步失败不阻断审批主流程（best-effort）
      console.warn('[SkillBindingService] 同步 Agent.bindSkills 失败（不阻断审批）', {
        agentId: binding.agentId,
        skillId: binding.skillId,
        error: syncErr instanceof Error ? syncErr.message : String(syncErr),
      })
    }

    await writeAuditLog({
      actor: approvedBy,
      action: "skill.binding.approved",
      targetType: "skill_binding",
      targetId: binding.id,
      detail: `L4 Skill 绑定审批通过，恢复为可调度状态 (agent: ${binding.agentId}, skill: ${binding.skillId})`,
      riskLevel: "high",
      workspaceId: binding.workspaceId,
      traceId: crypto.randomUUID(),
      contextSnapshot: {
        agentId: binding.agentId,
        skillId: binding.skillId,
        checkpointId,
      },
    }).catch((err: unknown) => {
      logger.warn("[SkillBindingService] 审批通过审计日志写入失败", {
        bindingId: binding.id,
        checkpointId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      bindingId: binding.id,
      agentId: binding.agentId,
      skillId: binding.skillId,
      approvalStatus: "approved",
    }
  }

  /**
   * 批量激活：审批通过后激活所有与 checkpointId 关联的 pending SkillBinding（v3.44.08-dev）。
   *
   * 用于 PUT /api/agents/[id]/skill-bindings 产生的多技能变更提案。
   * 该提案创建一个 ApprovalCheckpoint，所有新增绑定的 SkillBinding.pending 记录均关联此 checkpointId。
   * 审批通过后，本函数一次性激活全部，并同步 Agent.bindSkills 到最终状态。
   *
   * @param checkpointId ApprovalCheckpoint.checkpointId（proposalId 或 acp- 前缀均可）
   * @param approvedBy 审批人
   * @param finalSkillIds 审批通过后 Agent.bindSkills 应有的完整技能 ID 列表
   */
  static async approveBindingsByCheckpoint(
    checkpointId: string,
    approvedBy: string,
    finalSkillIds: string[],
  ): Promise<{
    activatedCount: number
    agentId: string
    finalBindSkills: string[]
  }> {
    // 0. v3.44.10-dev 提案时效性守卫（顶部统一入口）：解析关联提案，
    //    非技能提案 / 已被更新提案取代（superseded）/ 已 deprecated 的提案一律跳过，
    //    禁止激活 pending 行与写 bindSkills（过期快照会覆盖更新状态）。
    let linkedProposalId: string | null = null
    let linkedProposalType: string | null = null
    try {
      const cp = await prisma.approvalCheckpoint.findUnique({
        where: { checkpointId },
        select: { proposalId: true },
      })
      linkedProposalId = cp?.proposalId ?? null
      if (linkedProposalId) {
        const lp = await prisma.harnessProposal.findUnique({
          where: { id: linkedProposalId },
          select: { proposalType: true },
        })
        linkedProposalType = lp?.proposalType ?? null
      }
    } catch (resolveErr) {
      logger.warn("[SkillBindingService] 解析关联提案失败（继续原流程）", {
        checkpointId,
        error: resolveErr instanceof Error ? resolveErr.message : String(resolveErr),
      })
    }
    if (linkedProposalId && linkedProposalType && linkedProposalType !== "skill_binding") {
      // 非技能提案（连接器/记忆等）：bindSkills 与本 checkpoint 无关，绝不触碰
      return { activatedCount: 0, agentId: "", finalBindSkills: finalSkillIds }
    }
    if (linkedProposalId && linkedProposalType === "skill_binding") {
      const { checkProposalCurrency } = await import("./harness/proposal-currency")
      // agentId 取 checkpoint.inputSnapshot（提案创建时写入）用于同 agent 取代判定
      let agentIdForCurrency = ""
      let workspaceIdForCurrency = ""
      try {
        const cp = await prisma.approvalCheckpoint.findUnique({
          where: { checkpointId },
          select: { workspaceId: true, inputSnapshot: true },
        })
        workspaceIdForCurrency = cp?.workspaceId ?? ""
        const snap = cp?.inputSnapshot as Record<string, unknown> | null
        if (typeof snap?.agentId === "string") agentIdForCurrency = snap.agentId
      } catch { /* 缺失时跳过取代判定，走原流程 */ }
      if (agentIdForCurrency && workspaceIdForCurrency) {
        const currency = await checkProposalCurrency({
          proposalDbId: linkedProposalId,
          workspaceId: workspaceIdForCurrency,
          proposalType: "skill_binding",
          agentId: agentIdForCurrency,
        })
        if (!currency.applicable) {
          logger.warn("[SkillBindingService] 提案已被更新的提案取代/废弃，跳过激活与落盘", {
            checkpointId,
            proposalId: linkedProposalId,
            reason: currency.reason,
          })
          return { activatedCount: 0, agentId: "", finalBindSkills: finalSkillIds }
        }
      }
    }

    // 1. 找到所有关联此 checkpoint 的 pending SkillBinding
    const pendingBindings = await prisma.skillBinding.findMany({
      where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
      select: { id: true, agentId: true, skillId: true, workspaceId: true },
    })

    if (pendingBindings.length === 0) {
      // 2. 即使没有 pending，也要把 Agent.bindSkills 同步到最终状态（可能全为移除）。
      //
      // v3.44.10-dev 移除断链修复：纯移除提案不产生任何挂本 checkpointId 的 SkillBinding 行
      // （被移除技能的旧行在提案创建时已置 rejected 且保留旧 checkpointId，见
      // skill-binding-proposal-service.ts 移除侧处理），原实现经
      // findFirst(SkillBinding by checkpointId) 反查 agentId 必然落空 → agent.update 被静默
      // 跳过 → Agent.bindSkills 永不更新，移除永不生效。
      //
      // v3.44.10-dev P0 类型守卫（第二层防护）：本函数会被每个批准的 checkpoint 经
      // activateSkillBindingByApproval 调用，非 skill_binding 提案（连接器/记忆等）的
      // finalSkillIds 是退化的空数组——0-pending 路径一旦落盘就会清空 bindSkills
      //（实测连接器提案批准时清空了智能体全部技能）。因此落盘前必须校验关联提案类型：
      // 仅 skill_binding 提案（含纯移除）或无提案关联的历史直绑 checkpoint 才允许写 bindSkills。
      let linkedProposalType: string | null = null
      let resolvedAgentId = ""
      let resolvedWorkspaceId = ""
      try {
        const checkpoint = await prisma.approvalCheckpoint.findUnique({
          where: { checkpointId },
          select: { workspaceId: true, inputSnapshot: true, proposalId: true },
        })
        resolvedWorkspaceId = checkpoint?.workspaceId ?? ""
        const snapshot = checkpoint?.inputSnapshot as Record<string, unknown> | null
        if (typeof snapshot?.agentId === "string") resolvedAgentId = snapshot.agentId
        if (checkpoint?.proposalId) {
          const proposal = await prisma.harnessProposal.findUnique({
            where: { id: checkpoint.proposalId },
            select: { proposalType: true, proposedChange: true },
          })
          linkedProposalType = proposal?.proposalType ?? null
          if (!resolvedAgentId && proposal?.proposedChange) {
            const change = typeof proposal.proposedChange === "string"
              ? JSON.parse(proposal.proposedChange || "{}")
              : (proposal.proposedChange as Record<string, unknown> | null)
            if (typeof change?.agentId === "string") resolvedAgentId = change.agentId
          }
        }
      } catch (resolveErr) {
        logger.warn("[SkillBindingService] 从 checkpoint/proposal 解析 agentId 失败，回退旧行反查", {
          checkpointId,
          error: resolveErr instanceof Error ? resolveErr.message : String(resolveErr),
        })
      }
      if (linkedProposalType && linkedProposalType !== "skill_binding") {
        // 非技能提案：bindSkills 与本 checkpoint 无关，绝不触碰
        return { activatedCount: 0, agentId: "", finalBindSkills: finalSkillIds }
      }
      if (!resolvedAgentId) {
        // 末级回退：旧行为（对存量 pending 行挂本 checkpoint 的历史数据仍有效）
        const binding = await prisma.skillBinding.findFirst({
          where: { approvalCheckpointId: checkpointId },
          select: { agentId: true },
        })
        resolvedAgentId = binding?.agentId ?? ""
      }
      if (resolvedAgentId) {
        await prisma.agent.update({
          where: { id: resolvedAgentId },
          data: { bindSkills: JSON.stringify(finalSkillIds) },
        }).catch((syncErr) => {
          logger.warn("[SkillBindingService] 纯移除提案落盘 Agent.bindSkills 失败（不阻断审批）", {
            agentId: resolvedAgentId,
            error: syncErr instanceof Error ? syncErr.message : String(syncErr),
          })
        })
        await writeAuditLog({
          actor: approvedBy,
          action: "skill.binding.approved",
          targetType: "skill_binding",
          targetId: `batch-${checkpointId}`,
          detail: `纯移除/无新增提案落盘：Agent.bindSkills 已同步至最终状态（${finalSkillIds.length} 项）`,
          riskLevel: "medium",
          workspaceId: resolvedWorkspaceId,
          traceId: crypto.randomUUID(),
          contextSnapshot: {
            checkpointId,
            finalSkillIds,
            activatedCount: 0,
            pureRemoval: true,
          },
        }).catch((err: unknown) => {
          logger.warn("[SkillBindingService] 纯移除落盘审计写入失败", {
            checkpointId,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
      return { activatedCount: 0, agentId: resolvedAgentId, finalBindSkills: finalSkillIds }
    }

    const { agentId, workspaceId } = pendingBindings[0]

    // 3. 批量更新所有 pending → approved
    await prisma.skillBinding.updateMany({
      where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
      data: { approvalStatus: "approved", approvedAt: new Date(), approvedBy },
    })

    // 4. 同步 Agent.bindSkills 到最终状态
    await prisma.agent.update({
      where: { id: agentId },
      data: { bindSkills: JSON.stringify(finalSkillIds) },
    }).catch((syncErr) => {
      console.warn('[SkillBindingService] 同步 Agent.bindSkills 失败（不阻断审批）', {
        agentId,
        error: syncErr instanceof Error ? syncErr.message : String(syncErr),
      })
    })

    // 5. 写批量审计日志
    await writeAuditLog({
      actor: approvedBy,
      action: "skill.binding.approved",
      targetType: "skill_binding",
      targetId: `batch-${checkpointId}`,
      detail: `批量激活 ${pendingBindings.length} 个 SkillBinding，Agent.bindSkills 已同步至最终状态`,
      riskLevel: "high",
      workspaceId,
      traceId: crypto.randomUUID(),
      contextSnapshot: {
        checkpointId,
        activatedSkillIds: pendingBindings.map((b) => b.skillId),
        finalSkillIds,
        activatedCount: pendingBindings.length,
      },
    }).catch((err: unknown) => {
      logger.warn("[SkillBindingService] 批量审批审计日志写入失败", {
        checkpointId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      activatedCount: pendingBindings.length,
      agentId,
      finalBindSkills: finalSkillIds,
    }
  }

  /**
   * 审批拒绝：将 pending 绑定标记为 rejected（v3.44.03-dev）。
   *
   * 绑定记录保留（审计可追溯），但 approvalStatus=rejected 不可被调度执行。
   *
   * @param checkpointId L4 绑定创建时生成的 ApprovalCheckpoint ID（acp- 前缀）
   * @param rejectedBy 审批人
   */
  static async rejectBinding(checkpointId: string, rejectedBy: string): Promise<{
    bindingId: string
    agentId: string
    skillId: string
    approvalStatus: string
  }> {
    const binding = await prisma.skillBinding.findFirst({
      where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
    })

    if (!binding) {
      throw new Error(`未找到 checkpointId=${checkpointId} 对应的 pending SkillBinding`)
    }

    await prisma.skillBinding.update({
      where: { id: binding.id },
      data: {
        approvalStatus: "rejected",
        approvedBy: rejectedBy,
      },
    })

    // 从 Agent.bindSkills 中移除（向后兼容数组）
    try {
      const agent = await prisma.agent.findUnique({
        where: { id: binding.agentId },
        select: { bindSkills: true },
      })
      if (agent?.bindSkills) {
        let currentBoundIds: string[] = []
        try {
          currentBoundIds = JSON.parse(agent.bindSkills)
        } catch {}
        if (currentBoundIds.includes(binding.skillId)) {
          currentBoundIds = currentBoundIds.filter((id) => id !== binding.skillId)
          await prisma.agent.update({
            where: { id: binding.agentId },
            data: { bindSkills: JSON.stringify(currentBoundIds) },
          })
        }
      }
    } catch (err) {
      logger.warn("[SkillBindingService] 拒绝后清理 Agent.bindSkills 失败", {
        bindingId: binding.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // v3.44.10-dev 移除一致性修复：提案创建时被移除技能的既有 SkillBinding 行会被「提前」
    // 置为 rejected（skill-binding-proposal-service.ts 移除侧处理，先于审批发生）。
    // 若提案最终被拒绝，这些行必须还原为 approved/pending（技能仍在 bindSkills 中，绑定仍有效），
    // 否则 SkillBinding 表与 Agent.bindSkills 永久发散（技能 tab 显示已绑定、插件 tab 显示可挂载）。
    // 还原规则：removedSkillIds = previousSnapshot.bindSkills − proposedChange.skillBindings；
    //   行在提案创建前为 pending（挂更早的 checkpoint）→ 还原 pending，否则还原 approved。
    try {
      const checkpoint = await prisma.approvalCheckpoint.findUnique({
        where: { checkpointId },
        select: { proposalId: true },
      })
      if (checkpoint?.proposalId) {
        const proposal = await prisma.harnessProposal.findUnique({
          where: { id: checkpoint.proposalId },
          select: { proposalType: true, proposedChange: true, previousSnapshot: true },
        })
        if (proposal?.proposalType === "skill_binding") {
          const change = typeof proposal.proposedChange === "string"
            ? JSON.parse(proposal.proposedChange || "{}")
            : (proposal.proposedChange as Record<string, unknown> | null)
          const prev = typeof proposal.previousSnapshot === "string"
            ? JSON.parse(proposal.previousSnapshot || "{}")
            : (proposal.previousSnapshot as Record<string, unknown> | null)
          const finalSkillIds: string[] = Array.isArray(change?.skillBindings) ? change.skillBindings : []
          const prevBoundIds: string[] = Array.isArray(prev?.bindSkills) ? prev.bindSkills : []
          const prevPendingIds: string[] = Array.isArray(prev?.pendingSkillBindings)
            ? (prev.pendingSkillBindings as Array<{ skillId?: string }>).map((b) => b?.skillId).filter((v): v is string => typeof v === "string")
            : []
          const removedSkillIds = prevBoundIds.filter((skillId) => !finalSkillIds.includes(skillId))
          if (removedSkillIds.length > 0) {
            const restoreToPending = new Set(prevPendingIds)
            const rows = await prisma.skillBinding.findMany({
              where: { agentId: binding.agentId, skillId: { in: removedSkillIds }, workspaceId: binding.workspaceId },
              select: { id: true, skillId: true, approvalCheckpointId: true },
            })
            for (const row of rows) {
              // 仅还原「非本提案 checkpoint」的行：还原到提案创建前的状态
              // （pending 行保留其更早的 checkpointId；approved 行直接还原 approved）
              if (row.approvalCheckpointId === checkpointId) continue
              await prisma.skillBinding.update({
                where: { id: row.id },
                data: {
                  approvalStatus: restoreToPending.has(row.skillId) ? "pending" : "approved",
                  approvedBy: rejectedBy,
                },
              })
            }
          }
        }
      }
    } catch (restoreErr) {
      logger.warn("[SkillBindingService] 拒绝后还原被提前置 rejected 的移除行失败（不阻断主流程）", {
        checkpointId,
        error: restoreErr instanceof Error ? restoreErr.message : String(restoreErr),
      })
    }

    await writeAuditLog({
      actor: rejectedBy,
      action: "skill.binding.rejected",
      targetType: "skill_binding",
      targetId: binding.id,
      detail: `L4 Skill 绑定审批被拒绝 (agent: ${binding.agentId}, skill: ${binding.skillId})`,
      riskLevel: "high",
      workspaceId: binding.workspaceId,
      traceId: crypto.randomUUID(),
      contextSnapshot: {
        agentId: binding.agentId,
        skillId: binding.skillId,
        checkpointId,
      },
    }).catch((err: unknown) => {
      logger.warn("[SkillBindingService] 审批拒绝审计日志写入失败", {
        bindingId: binding.id,
        checkpointId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      bindingId: binding.id,
      agentId: binding.agentId,
      skillId: binding.skillId,
      approvalStatus: "rejected",
    }
  }

  /**
   * 查询可调度的 SkillBinding（approvalStatus = approved）。
   *
   * Skill 执行路径应使用此方法，排除 pending / rejected 绑定。
   */
  static async listSchedulableBindings(agentId: string, workspaceId: string) {
    return prisma.skillBinding.findMany({
      where: { agentId, workspaceId, approvalStatus: "approved" },
      include: {
        skill: {
          select: {
            id: true,
            name: true,
            automationLevel: true,
          },
        },
      },
    })
  }
}
