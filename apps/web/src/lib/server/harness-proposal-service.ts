/**
 * Harness Proposal Mutation Service — Agent 演化提案的审批与变更应用
 *
 * 三域归属：Hermes Control Kernel（治理层 — 提案生命周期）
 *
 * 职责边界（P2 厘清）：
 *   - decideProposal()       → 处理 HarnessProposal 的 approve/reject 决策
 *                               （评估引擎产出的 Agent 自动演化建议）
 *   - applyProposalChangesIfAny() → 将 approved 提案变更落地到 Agent/SkillBinding
 *
 * 注意区别于 approval.ts：
 *   - approval.ts 处理 ApprovalCheckpoint（高危动作执行前的人工审批门禁）
 *   - 本文件处理 HarnessProposal（Agent 演化提案的生命周期决策）
 *   - 两条路径在运行时可能串联：proposal approved → 下次 Agent 执行通过 guardrail 检查时
 *     无需再创建 checkpoint（已通过提案审批）
 */
import { prisma } from "@/lib/prisma"
import { createAuditEntry, updateAuditEntry, writeAuditLog } from "@/lib/server/audit"
import { writeAgentLog } from "@/lib/server/agent-log"
import { checkAutomationGate } from "@/lib/server/guardrail"
import type { HarnessProposal, Prisma } from "@/generated/prisma-v3/client"
import type { AuditRiskLevel } from "@/types"
import { HarnessProposalSchema, AuditAction } from "@orrix/agent-os/event-contracts"
import { rollbackHarnessProposal } from "@orrix/agent-os/kernel"

export function serializeProposal(p: HarnessProposal) {
  // Parse JSON fields if they're strings (Prisma may return JSON as strings)
  const parseJsonField = (val: unknown, fallback: unknown = []) => {
    if (val === null || val === undefined) return fallback
    if (typeof val === "string") {
      try {
        return JSON.parse(val)
      } catch {
        return fallback
      }
    }
    return val
  }

  // Validate enum values with fallbacks
  const validTargetComponents = ["任务边界", "上下文供给", "工具接入", "反馈闭环", "安全护栏", "进化调度器", "harness_config"]
  const validRiskLevels = ["low", "medium", "high", "critical"]
  const validAutomationLevels = ["L1", "L2", "L3", "L4"]

  // Parse and validate proposedChange
  const rawProposedChange = parseJsonField(p.proposedChange, null)
  let proposedChange: Record<string, unknown> | null = null  // allow unknown extra keys (agentId etc.)
  if (rawProposedChange && typeof rawProposedChange === "object") {
    proposedChange = {
      targetComponent: validTargetComponents.includes(rawProposedChange.targetComponent)
        ? rawProposedChange.targetComponent
        : "工具接入", // fallback
      description: rawProposedChange.description || "",
      riskLevel: validRiskLevels.includes(rawProposedChange.riskLevel)
        ? rawProposedChange.riskLevel
        : "medium", // fallback
      automationLevel: validAutomationLevels.includes(rawProposedChange.automationLevel)
        ? rawProposedChange.automationLevel
        : "L2", // fallback
    }
  } else {
    proposedChange = {
      targetComponent: "工具接入",
      description: String(rawProposedChange ?? ""),
      riskLevel: "low",
      automationLevel: "L1",
    }
  }

  return HarnessProposalSchema.parse({
    id: p.id, proposalId: p.proposalId, workspaceId: p.workspaceId,
    triggeredBy: p.triggeredBy, triggerReason: p.triggerReason,
    problemStatement: p.problemStatement,
    // evidence schema 要求 z.array(z.string())，但 DB 中可能存储对象数组
    // —— 将每个元素转为字符串（对象则 JSON.stringify）
    evidence: parseJsonField(p.evidence).map((e: unknown) =>
      typeof e === "string" ? e : JSON.stringify(e)
    ),
    proposedChange, requiresHumanApproval: p.requiresHumanApproval,
    estimatedImpact: p.estimatedImpact, affectedAgents: parseJsonField(p.affectedAgents),
    // rollbackPlan schema 要求 z.string()，但 DB 中可能为 null
    // —— null 转为空字符串（schema .default("") 只对 undefined 生效，null 会报错）
    rollbackPlan: p.rollbackPlan ?? "",
    status: p.status === "rolled_back" ? "rolled-back" : p.status,
    reviewedBy: p.reviewedBy ?? null, reviewedAt: p.reviewedAt ? p.reviewedAt.toISOString() : null,
    previousSnapshot: p.previousSnapshot ?? null,
    createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(), version: "1.0.0",
  })
}

export async function findProposalByIdOrAlias(id: string, workspaceId: string) {
  const where = id.startsWith("HEP-") ? { proposalId: id, workspaceId } : { id, workspaceId }
  return prisma.harnessProposal.findFirst({ where })
}



export async function decideProposal(opts: { existing: HarnessProposal; action: "approve" | "reject"; reviewedBy: string; confirm: boolean; workspaceId: string }) {
  const propChange = opts.existing.proposedChange as { automationLevel?: string; riskLevel?: "low" | "medium" | "high" | "critical" } | null

  if (opts.action === "reject" && opts.existing.status === "canary") {
    // 如果在灰度观察期（canary）被拒绝，必须执行回滚逻辑还原快照
    const rollbackResult = await rollbackHarnessProposal(
      {
        proposalId: opts.existing.id,
        workspaceId: opts.workspaceId,
        actor: opts.reviewedBy,
        reason: "Canary 阶段人工手动终止并拒绝提案",
      },
      {
        prisma,
        writeAudit: async (input) => {
          await writeAuditLog({
            workspaceId: input.workspaceId,
            actor: input.actor,
            action: input.action,
            targetType: input.targetType,
            targetId: input.targetId,
            detail: input.detail,
            riskLevel: input.riskLevel === "critical" ? "high" : input.riskLevel ?? "low",
            triggeredBy: input.triggeredBy ?? "system",
            contextSnapshot: input.contextSnapshot,
          });
        },
      }
    );
    if (!rollbackResult.ok) {
      return { ok: false as const, response: Response.json({ success: false, error: rollbackResult.message }, { status: 400 }) };
    }
    const updatedProposal = await prisma.harnessProposal.findUnique({
      where: { id: opts.existing.id }
    });
    return { ok: true as const, proposal: updatedProposal };
  }

  if (opts.action === "approve") {
    // riskLevel 入参为非空 string；缺失时按 low 兜底（与 resolveAutomationLevel 对 unknown 的 L1 派生一致）
    const gate = await checkAutomationGate({ automationLevel: propChange?.automationLevel, riskLevel: propChange?.riskLevel ?? 'low', confirmed: opts.confirm, actionName: "批准" })
    if (!gate.ok) return { ok: false as const, response: gate.response }
  }
  // ── 修复 v3.00.07-beta：按 riskLevel 决定下游状态，与 kernel `shouldEnterCanary` 对齐
  //    - riskLevel ∈ {high, critical} → "canary"（进入灰度观察期，HarnessCanary 由后续 evaluate 触发）
  //    - riskLevel ∈ {low, medium}    → "active"（直接激活，跳过 canary）
  //    - reject                         → "rejected"
  // 提前到 audit 之前定义，避免 TDZ
  // status 列类型为 HarnessProposalStatus 枚举，显式标注字面量联合防止推断放宽为 string
  const approveStatus: 'canary' | 'active' | 'rejected' =
    opts.action === "approve"
      ? (propChange?.riskLevel === "high" || propChange?.riskLevel === "critical"
          ? "canary"
          : "active")
      : "rejected"
  const entry = await createAuditEntry({
    actor: opts.reviewedBy,
    // ── v3.00.07-beta 修复：用 PROPOSAL_APPROVE / PROPOSAL_REJECT 分类（§8.1 对齐）
    //    与 APPROVAL_GRANTED/REJECTED（ApprovalCheckpoint 决策）的语义区分开
    action: opts.action === "approve" ? AuditAction.PROPOSAL_APPROVE : AuditAction.PROPOSAL_REJECT,
    targetType: "proposal",
    targetId: opts.existing.id,
    detail: `${opts.existing.proposalId} · ${propChange?.automationLevel} → ${approveStatus}`,
    riskLevel: propChange?.riskLevel as AuditRiskLevel,
    workspaceId: opts.workspaceId,
    triggeredBy: "user",
  })
  const data = {
    status: approveStatus,
    reviewedBy: opts.reviewedBy,
    reviewedAt: new Date(),
    ...(opts.action === "approve" && (propChange?.riskLevel === "high" || propChange?.riskLevel === "critical")
      ? { canaryStartedAt: new Date() }
      : {}),
  }
  const proposal = await prisma.harnessProposal.update({ where: { id: opts.existing.id }, data })
  await updateAuditEntry({ auditId: entry.auditId, status: "success" })
  if (opts.action === "reject") void writeAgentLog({ workspaceId: opts.workspaceId, source: 'human-correction', taskName: `提案已拒绝：${opts.existing.proposalId}`, status: 'success', duration: '0s', detail: `提案已被拒绝`, riskLevel: 'medium' })
  return { ok: true as const, proposal }
}

/**
 * 激活/应用提案修改
 * 如果是技能绑定变更 (skill_binding)，则把变更同步写入 Agent.bindSkills、SkillBinding 关系表、Skill.usedByAgents
 *
 * P0-4 修复（2026-07-07）：补齐 Skill.usedByAgents 正向同步。
 * 修复前：仅更新 Agent.bindSkills + SkillBinding 表，Skill.usedByAgents 永远为空。
 *         但 rollback.ts:447-491 在回滚时会更新 Skill.usedByAgents，形成正反向不对称。
 * 修复后：以 SkillBinding 表为真相源，对受影响的 skillId 重建 usedByAgents，
 *         与 rollback.ts 保持对称。正反向路径均同步 usedByAgents。
 */
export async function applyProposalChangesIfAny(proposalId: string, tx: Prisma.TransactionClient) {
  const proposal = await tx.harnessProposal.findUnique({
    where: { id: proposalId }
  })
  if (!proposal) return

  const proposedChange = typeof proposal.proposedChange === 'string'
    ? JSON.parse(proposal.proposedChange)
    : proposal.proposedChange

  if (proposedChange && proposedChange.targetComponent === 'skill_binding') {
    const { agentId, skillBindings } = proposedChange
    if (agentId && Array.isArray(skillBindings)) {
      // 1. 更新 Agent 中的 bindSkills 字段
      await tx.agent.update({
        where: { id: agentId },
        data: {
          bindSkills: JSON.stringify(skillBindings)
        }
      })

      // 2. 更新 SkillBinding 关系表
      // 先删除现有的所有绑定，收集受影响的 skillId（旧绑定 + 新绑定的并集）
      const existingBindings = await tx.skillBinding.findMany({
        where: { agentId },
        select: { skillId: true }
      })
      const affectedSkillIds = new Set<string>([
        ...existingBindings.map((b) => b.skillId),
        ...skillBindings as string[]
      ])

      await tx.skillBinding.deleteMany({
        where: { agentId }
      })
      // 再重新插入新的绑定
      for (const skillId of skillBindings) {
        await tx.skillBinding.create({
          data: {
            workspaceId: proposal.workspaceId,
            agentId,
            skillId
          }
        })
      }

      // 3. P0-4 修复：同步 Skill.usedByAgents
      // 以 SkillBinding 表为真相源，对每个受影响的 skillId 重建 usedByAgents。
      // 这种方式天然对称：不关心增删差异，直接反查 SkillBinding 表重建 JSON 数组。
      // 与 rollback.ts:447-491 的增量追加/移除模式不同（rollback 基于快照对比），
      // 这里基于"重建后的 SkillBinding 表为真相源"，更适合提案应用场景。
      //
      // P1-3 弃用说明（2026-07-19）：前端已改用 /api/skills/batch-bindings 直查
      // SkillBinding 表，usedByAgents JSON 字段不再被读取。此写入保留仅为向后兼容
      // 缓存 + 维持与 rollback.ts 的正反向对称性，未来可统一移除。
      for (const skillId of affectedSkillIds) {
        const allBindings = await tx.skillBinding.findMany({
          where: { skillId },
          select: { agentId: true }
        })
        const usedByAgents = allBindings.map((b) => b.agentId)
        await tx.skill.update({
          where: { id: skillId },
          data: {
            usedByAgents: JSON.stringify(usedByAgents)
          }
        })
      }

    }
  }

  if (proposedChange && proposedChange.targetComponent === 'harness_config') {
    const { agentId, harnessConfig } = proposedChange
    // 整段快照：审批/晋级激活后把 after 写入 Agent.harnessConfigJson（运行时载体），回滚读 before
    if (agentId && harnessConfig && harnessConfig.after) {
      await tx.agent.update({
        where: { id: agentId },
        data: { harnessConfigJson: JSON.stringify(harnessConfig.after) }
      })
    }
  }
}