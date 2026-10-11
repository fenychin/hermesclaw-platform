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
  // v3.44.08-dev: 追加 connector_policy（连接器绑定提案，历史值「连接器策略」保留兼容），
  // 与 TargetComponentSchema 枚举扩展保持一致，避免序列化被降级为「工具接入」
  const validTargetComponents = ["任务边界", "上下文供给", "工具接入", "反馈闭环", "安全护栏", "进化调度器", "harness_config", "connector_policy", "连接器策略"]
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
  //    - riskLevel ∈ {high, critical} → "approved"（先置 approved；v3.44.08-dev：由
  //      linkProposalDecisionToApply 捕获 pre-canary 快照后 startCanary 物理启动灰度，
  //      startCanary 强校验 approved 且在事务内自行把提案推进为 canary。
  //      修复前本路径直接置 "canary" 但不创建 HarnessCanary 行，提案永远卡死在
  //      canary 状态：巡检只扫 running canary → 永不晋级 → 变更永不应用）
  //    - riskLevel ∈ {low, medium}    → "active"（直接激活，跳过 canary）
  //    - reject                         → "rejected"
  // 提前到 audit 之前定义，避免 TDZ
  // status 列类型为 HarnessProposalStatus 枚举，显式标注字面量联合防止推断放宽为 string
  const approveStatus: 'canary' | 'active' | 'approved' | 'rejected' =
    opts.action === "approve"
      ? (propChange?.riskLevel === "high" || propChange?.riskLevel === "critical"
          ? "approved"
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

  // ── v3.44.08-dev P0 闭环修复：PATCH 审批路径补齐「批准 → 应用」后半环 ────────
  // 修复前：本路径只推进 HarnessProposal.status，既不联动关联的 ApprovalCheckpoint，
  // 也不执行 applyProposalChangesIfAny——skill_binding / connector_policy / harness_config
  // 提案经前端审批详情页（reviewProposal → PATCH）批准后永不落地（与连接器绑定断点同源）。
  await linkProposalDecisionToApply(opts, proposal, approveStatus)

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
      // v3.44.10-dev 提案时效性守卫：已被更新的同类型提案取代 / 已 deprecated 的提案
      // 禁止应用（过期全量快照会覆盖更新状态——实测旧提案批准把已解除挂载的技能写回）
      const { checkProposalCurrency } = await import('./harness/proposal-currency')
      const currency = await checkProposalCurrency({
        proposalDbId: proposal.id, workspaceId: proposal.workspaceId,
        proposalType: 'skill_binding', agentId,
      })
      if (!currency.applicable) return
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

  // v3.44.08-dev: 连接器绑定提案（connector_policy）落地分支。
  // 修复「审批通过后绑定不生效」闭环断点：把 proposedChange.connectorBindings
  // （最终绑定列表）落盘 Agent.bindConnectors，并同步 Connector.usedByAgents 反向索引。
  // 幂等：重复应用写入相同列表。targetComponent 兼容历史值「连接器策略」与规范值 connector_policy。
  if (
    proposedChange &&
    (proposedChange.targetComponent === 'connector_policy' ||
      proposedChange.targetComponent === '连接器策略')
  ) {
    const { agentId, connectorBindings } = proposedChange
    if (agentId && Array.isArray(connectorBindings)) {
      // v3.44.10-dev 提案时效性守卫：同 skill_binding 分支（canary 晋级路径的过期快照防护）
      const { checkProposalCurrency } = await import('./harness/proposal-currency')
      const currency = await checkProposalCurrency({
        proposalDbId: proposal.id, workspaceId: proposal.workspaceId,
        proposalType: 'connector_policy', agentId,
      })
      if (!currency.applicable) return
      // 动态导入：connector-binding-proposal-service 静态依赖 approval.ts，避免形成静态环
      const { applyConnectorBindingsToAgent } = await import(
        './connector-binding-proposal-service'
      )
      await applyConnectorBindingsToAgent(tx, {
        workspaceId: proposal.workspaceId,
        agentId,
        connectorIds: connectorBindings,
      })
    }
  }
}

/**
 * v3.44.08-dev：PATCH 审批决策后的联动应用（对齐 POST /approve 路由 P0-1 语义）。
 *
 * 1) 有关联 pending 检查点 → decideApprovalCheckpoint 统一落批准/拒绝后钩子
 *    （技能绑定激活 / 连接器绑定落盘 Agent.bindConnectors / APPROVAL_* 审计 / 拒绝侧
 *    SkillBinding 驳回），runL3Gate 直接放行（入口已过 checkAutomationGate，避免
 *    confirmed 透传丢失，与 approve 路由同款）；
 * 2) 无检查点且直接激活（low/medium → active）→ 事务内执行 applyProposalChangesIfAny
 *    兜底（覆盖评估引擎/人工直建的无检查点提案）；
 * 3) 高危（→ 先置 approved）→ 捕获 pre-canary 快照并 startCanary 物理启动灰度
 *    （修复前直接置 "canary" 但无 HarnessCanary 行，提案卡死、变更永不应用）。
 *
 * 联动失败不阻断提案决策本身（提案状态已持久化），仅写 approval.link_failed 降级审计。
 */
async function linkProposalDecisionToApply(
  opts: { existing: HarnessProposal; action: "approve" | "reject"; reviewedBy: string; workspaceId: string },
  proposal: HarnessProposal,
  approveStatus: "canary" | "active" | "approved" | "rejected",
): Promise<void> {
  try {
    const linkedCheckpoint = await prisma.approvalCheckpoint.findFirst({
      where: {
        proposalId: opts.existing.id,
        workspaceId: opts.workspaceId,
        decision: "pending", // 只处理 pending 状态（幂等防御）
      },
      orderBy: { requestedAt: "desc" },
    })

    if (linkedCheckpoint) {
      const { decideApprovalCheckpoint } = await import("./approval")
      await decideApprovalCheckpoint(
        linkedCheckpoint.checkpointId,
        opts.action === "approve" ? "approved" : "rejected",
        opts.reviewedBy,
        `提案 ${opts.existing.proposalId} 经 PATCH 审批路由联动决策`,
        {
          // decideProposal 入口已过 checkAutomationGate（含 L4 拒绝 + L3 二次确认），
          // 此处直接放行，避免重复 gate 导致 confirmed 透传丢失；
          // writeAuditLog 走默认依赖（ApprovalDeps 必填成员，占位以满足类型）
          runL3Gate: async () => ({ ok: true as const }),
          writeAuditLog: async () => {},
        },
      )
    } else if (opts.action === "approve" && approveStatus === "active") {
      // 无检查点提案：直接激活时在事务内兜底执行变更应用
      await prisma.$transaction((tx) => applyProposalChangesIfAny(proposal.id, tx))
    }

    if (opts.action === "approve" && approveStatus === "approved") {
      // 高危提案（high/critical）：对齐 approve 路由——捕获 pre-canary 快照 + 物理启动 Canary
      const { captureSnapshot, getLatestSnapshot } = await import("@/lib/server/harness-snapshot")
      const { startCanary } = await import("@/lib/server/canary")

      // update 返回行优先，异常环境下回退入参 existing（affectedAgents 结构一致）
      const sourceRow = (proposal ?? opts.existing) as HarnessProposal
      let agentIds: string[] = []
      try {
        agentIds = typeof sourceRow.affectedAgents === "string"
          ? JSON.parse(sourceRow.affectedAgents) || []
          : Array.isArray(sourceRow.affectedAgents) ? sourceRow.affectedAgents : []
      } catch {}

      for (const agentId of agentIds.length > 0 ? agentIds : ["default"]) {
        await captureSnapshot({
          workspaceId: sourceRow.workspaceId,
          agentId,
          proposalId: sourceRow.id,
          snapshotType: "pre-canary",
          createdBy: "system",
        })
      }

      const targetAgentId = agentIds.length > 0 ? agentIds[0] : "default"
      const snapshot = await getLatestSnapshot(sourceRow.workspaceId, targetAgentId)
      if (snapshot) {
        await startCanary({
          proposalId: sourceRow.id,
          workspaceId: sourceRow.workspaceId,
          agentId: targetAgentId,
          snapshotId: snapshot.snapshotId,
          startedBy: opts.reviewedBy,
        })
      }
    }
  } catch (linkErr) {
    console.error("[decideProposal] 审批联动（checkpoint/apply/canary）失败（不阻断提案决策）:", linkErr)
    try {
      await writeAuditLog({
        workspaceId: opts.workspaceId,
        actor: "system",
        action: "approval.link_failed",
        targetType: "proposal",
        targetId: proposal.id,
        detail: `PATCH 审批后联动失败: ${linkErr instanceof Error ? linkErr.message : String(linkErr)}`,
        riskLevel: "high",
        triggeredBy: "system",
        contextSnapshot: { proposalId: proposal.id, errorCode: "APPROVAL_LINK_FAILED" },
      })
    } catch {
      // 审计失败不掩盖原始错误
    }
  }
}