import { AuditAction } from "@orrix/agent-os/event-contracts"
/**
 * Project Context Service — 项目空间治理对象 CRUD
 *
 * 涵盖：ProjectInstruction（项目指令，R-05a 前为 ProjectContextPolicy）、FileRecord（项目文件）、
 *       ProjectSkillBinding（绑定技能）、ProjectPriorityLink（优先连接，R-05a 前为 ProjectConnectorPolicy）
 *
 * 三域归属：Hermes Control Kernel（治理层 — 项目级策略）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import type { CreateApprovalCheckpointInput } from "@/lib/server/approval"
import crypto from "node:crypto"

/** L4 自动化等级：绑定此类 Skill 必须人工审批（AGENTS.md §5.2） */
export const L4_AUTOMATION_LEVEL = "L4"

/** 项目级 L4 绑定审批有效期：24 小时（与 Agent 域 SkillBindingService 对齐） */
export const PROJECT_SKILL_BINDING_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000

// ─── ProjectInstruction（项目指令，R-05a 前为 ContextPolicy）─────────────────────────────────

export async function getProjectContext(projectId: string, workspaceId: string) {
  // P2 防御深度补强（第三波 2026-07-20）：所有 4 个查询在 SQL 层一次性过滤 workspaceId
  //   原实现依赖调用方前置 findProjectOrThrow 校验项目归属，service 函数本身未使用 workspaceId
  //   现实现：即使调用方缺失前置校验（被绕过），service 层仍能拒绝跨租户读取
  //   注意：ProjectInstruction 改用 findFirst（projectId 非主键，虽有 @@unique 但加 workspaceId 后只能 findFirst）
  const [instruction, files, skillBindings, priorityLinks] = await Promise.all([
    prisma.projectInstruction.findFirst({ where: { projectId, workspaceId } }),
    prisma.fileRecord.findMany({
      where: { relatedProjectId: projectId, workspaceId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    }),
    // P2.3: 过滤软删除的绑定（deletedAt: null）+ 仅返回 approved 状态
    prisma.projectSkillBinding.findMany({
      where: { projectId, workspaceId, deletedAt: null, approvalStatus: "approved" },
      include: { skill: { select: { id: true, name: true, description: true } } },
      orderBy: { createdAt: "desc" },
    }),
    // P2.3: 过滤软删除的优先链接（deletedAt: null）
    prisma.projectPriorityLink.findMany({
      where: { projectId, workspaceId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    }),
  ])

  return {
    instruction: instruction
      ? { content: instruction.content, updatedAt: instruction.updatedAt.toISOString() }
      : null,
    files: files.map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      type: f.type,
      url: f.url,
      parseStatus: f.parseStatus,
      uploadedAt: f.createdAt.toISOString(),
      // 完整提取文本（LLM 上下文注入用，最大 12,000 字符）
      // fallback: parseContent 为空时降级到 parseSummary（旧文件兼容）
      content: f.parseStatus === "parsed" ? (f.parseContent || f.parseSummary || null) : null,
    })),
    skills: skillBindings.map((b) => ({
      id: b.id,
      skillId: b.skillId,
      name: b.skill.name,
      description: b.skill.description ?? "",
    })),
    connections: priorityLinks.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
      connectorId: c.connectorId,
    })),
  }
}

// 注：getProjectContext 内部已通过 prisma.fileRecord.findMany 的 deletedAt: null 过滤软删除文件
// P2.3: 同时需过滤软删除的 skillBinding 与 priorityLink（以下查询已更新）

export async function updateProjectInstruction(
  projectId: string,
  workspaceId: string,
  content: string,
) {
  const actor = await actorFromSession()
  // P2 防御深度补强（第三波 2026-07-20）：findFirst + workspaceId SQL 层过滤
  //   原 findUnique 仅按 projectId @@unique 索引查询，未在 SQL 层校验 workspaceId
  const existing = await prisma.projectInstruction.findFirst({ where: { projectId, workspaceId } })

  const policy = existing
    ? await prisma.projectInstruction.update({
        where: { projectId },
        data: { content },
      })
    : await prisma.projectInstruction.create({
        data: { projectId, workspaceId, content },
      })

  void writeAuditLog({
    actor,
    action: AuditAction.PROJECT_CONTEXT_UPDATED,
    targetType: "project",
    targetId: projectId,
    detail: `更新项目指令（${content.length} 字符）`,
    riskLevel: "low",
    workspaceId,
  })

  return { content: policy.content, updatedAt: policy.updatedAt.toISOString() }
}

// ─── FileRecord（项目文件）────────────────────────────────────

export async function addProjectFile(
  projectId: string,
  workspaceId: string,
  data: { id?: string; name: string; type: string; mimeType: string; size: number; url: string },
) {
  const actor = await actorFromSession()

  let file
  if (data.id) {
    // 上传时已创建 FileRecord（uploadFile 已设置 relatedProjectId）
    // 只需确认关联存在，不创建重复记录
    const existing = await prisma.fileRecord.findUnique({
      where: { id: data.id },
    })
    if (!existing) {
      throw new Error("文件记录不存在")
    }
    // 如果 relatedProjectId 未设置（旧数据兼容）或文件被软删除过，则更新
    if (existing.relatedProjectId !== projectId || existing.deletedAt !== null) {
      file = await prisma.fileRecord.update({
        where: { id: data.id },
        data: { relatedProjectId: projectId, deletedAt: null },
      })
    } else {
      file = existing
    }
  } else {
    // 无 id 时创建新记录（兼容旧逻辑）
    file = await prisma.fileRecord.create({
      data: {
        workspaceId,
        name: data.name,
        type: data.type,
        mimeType: data.mimeType,
        size: data.size,
        url: data.url,
        relatedProjectId: projectId,
        operatedBy: actor,
      },
    })
  }

  void writeAuditLog({
    actor,
    action: AuditAction.PROJECT_FILE_ADDED,
    targetType: "file",
    targetId: file.id,
    detail: `添加项目文件: ${data.name}`,
    riskLevel: "low",
    workspaceId,
  })

  return {
    id: file.id,
    name: file.name,
    size: file.size,
    type: file.type,
    url: file.url,
    uploadedAt: file.createdAt.toISOString(),
    // 返回文件内容（LLM 上下文注入用）
    content: file.parseStatus === "parsed" ? (file.parseContent || file.parseSummary || null) : null,
  }
}

export async function removeProjectFile(fileId: string, projectId: string, workspaceId: string) {
  const actor = await actorFromSession()
  // 遵循 AGENTS.md §3.5：禁止物理删除，使用软删除
  await prisma.fileRecord.update({
    where: { id: fileId },
    data: { deletedAt: new Date() },
  })

  void writeAuditLog({
    actor,
    action: AuditAction.PROJECT_FILE_REMOVED,
    targetType: "file",
    targetId: fileId,
    detail: `移除项目文件`,
    riskLevel: "low",
    workspaceId,
  })

  return { ok: true }
}

// ─── ProjectSkillBinding（绑定技能）───────────────────────────

/**
 * 绑定 Skill 到 Project。
 *
 * P0-1 修复（2026-07-13）：与 Agent 域 `SkillBindingService.createBinding` 对齐
 * L4 自动化门禁 + ApprovalCheckpoint + 事务回滚 + 审计留痕。
 *
 * 治理流程（AGENTS.md §4.7 + §6.5）：
 *   1. 校验 Project + Skill 存在且同 workspace
 *   2. 幂等：已存在绑定则直接返回
 *   3. skill.automationLevel=L4 → 创建 ApprovalCheckpoint（riskLevel: high, fail-closed）
 *   4. 创建 ProjectSkillBinding 记录（L4 → pending，非 L4 → approved）
 *   5. 写 AuditLog（project.skill.bound），失败回滚写 skill.binding.rollback
 *
 * @returns 绑定结果（含 approvalStatus / approvalCheckpointId / auditTraceId）
 */
export async function addProjectSkillBinding(
  projectId: string,
  workspaceId: string,
  skillId: string,
) {
  const actor = await actorFromSession()
  const auditTraceId = crypto.randomUUID()

  // 1. 校验 Project + Skill 存在且同 workspace
  // P1-5 修复（2026-07-19）：project.findUnique → findFirst + deletedAt: null
  // P2 防御深度补强（第三波 2026-07-20）：SQL 层一次性过滤 workspaceId + deletedAt，
  //   避免读取跨租户数据到 JS 层；skill 同步改为 findFirst + workspaceId 过滤
  const [project, skill] = await Promise.all([
    prisma.project.findFirst({
      where: { id: projectId, workspaceId, deletedAt: null },
      select: { id: true, name: true },
    }),
    prisma.skill.findFirst({
      where: { id: skillId, workspaceId },
      select: {
        id: true,
        name: true,
        description: true,
        automationLevel: true,
        version: true,
      },
    }),
  ])
  if (!project) throw new Error(`Project 不存在或跨租户: ${projectId}`)
  if (!skill) throw new Error(`Skill 不存在或跨租户: ${skillId}`)

  // 2. 幂等：已存在活跃绑定则直接返回
  // P2.3: 改用 findFirst + deletedAt: null（原 @@unique 已移除，partial unique index 在 DB 层保障）
  const existing = await prisma.projectSkillBinding.findFirst({
    where: { projectId, skillId, deletedAt: null },
  })
  if (existing) {
    return {
      id: existing.id,
      skillId: existing.skillId,
      name: skill.name,
      description: skill.description ?? "",
      approvalStatus: existing.approvalStatus,
      approvalCheckpointId: existing.approvalCheckpointId,
      auditTraceId,
    }
  }

  // P2.3: 检查是否存在已软删除的同 (projectId, skillId) 绑定 — 如有则"复活"而非新建
  // 这样保留历史审计轨迹的同时，允许用户重新绑定同一技能
  const softDeletedBinding = await prisma.projectSkillBinding.findFirst({
    where: { projectId, skillId, deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    take: 1,
  })

  // 3. L4 自动化等级 → 创建 ApprovalCheckpoint（fail-closed）
  let approvalCheckpointId: string | null = null
  let approvalStatus: "approved" | "pending" = "approved"
  if (skill.automationLevel === L4_AUTOMATION_LEVEL) {
    approvalCheckpointId = `acp-${crypto.randomUUID()}`
    approvalStatus = "pending"

    const { createApprovalCheckpoint } = await import("@/lib/server/approval")
    try {
      await createApprovalCheckpoint({
        checkpointId: approvalCheckpointId,
        workspaceId,
        triggerReason: ApprovalTriggerReason.SKILL_BINDING_L4_APPROVAL,
        riskLevel: "high",
        automationLevel: "L2",
        actionSummary: `L4 Skill 绑定审批（项目）：${skill.name} → Project ${project.name}`,
        inputSnapshot: {
          projectId,
          skillId,
          skillName: skill.name,
          skillVersion: skill.version,
          automationLevel: skill.automationLevel,
          auditTraceId,
        },
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + PROJECT_SKILL_BINDING_APPROVAL_EXPIRY_MS),
        creator: actor,
      } as CreateApprovalCheckpointInput, {
        writeAuditLog: async (auditInput) => {
          await writeAuditLog(auditInput)
        },
      })
    } catch (err) {
      // fail-closed：审批点创建失败必须拒绝绑定
      throw new Error(
        `L4 Skill 审批点创建失败，绑定被拒绝：${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    }
  }

  // 4. 创建 ProjectSkillBinding 记录（带失败回滚）
  // P2.3: 若存在已软删除的同 (projectId, skillId) 绑定，则"复活"而非新建（保留审计轨迹）
  const bindingId = softDeletedBinding?.id ?? crypto.randomUUID()
  try {
    if (softDeletedBinding) {
      // 复活：清除 deletedAt，重置审批状态（重新走 L4 审批流程）
      await prisma.projectSkillBinding.update({
        where: { id: softDeletedBinding.id },
        data: {
          deletedAt: null,
          approvalStatus,
          approvalCheckpointId,
          approvedAt: null,
          approvedBy: null,
        },
      })
    } else {
      await prisma.projectSkillBinding.create({
        data: {
          id: bindingId,
          projectId,
          skillId,
          workspaceId,
          approvalStatus,
          approvalCheckpointId,
        },
      })
    }
  } catch (err) {
    // 失败回滚 + 审计
    await writeAuditLog({
      actor,
      action: AuditAction.SKILL_BINDING_ROLLBACK,
      targetType: "project_skill_binding",
      targetId: bindingId,
      detail: `Project Skill 绑定失败，已回滚 (project: ${projectId}, skill: ${skillId})`,
      riskLevel: "medium",
      workspaceId,
      traceId: auditTraceId,
      contextSnapshot: {
        projectId,
        skillId,
        error: err instanceof Error ? err.message : String(err),
      },
    }).catch(() => {})
    throw new Error(
      `Project Skill 绑定失败，已回滚: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }

  // 5. 写审计日志 project.skill.bound
  await writeAuditLog({
    actor,
    action: AuditAction.PROJECT_SKILL_BOUND,
    targetType: "skill",
    targetId: skillId,
    detail: `绑定技能到项目「${project.name}」: ${skill.name}${
      skill.automationLevel === L4_AUTOMATION_LEVEL
        ? " [L4 待审批]"
        : ""
    }`,
    riskLevel: skill.automationLevel === L4_AUTOMATION_LEVEL ? "high" : "low",
    workspaceId,
    traceId: auditTraceId,
    contextSnapshot: {
      projectId,
      skillId,
      skillName: skill.name,
      skillAutomationLevel: skill.automationLevel,
      approvalCheckpointId,
      approvalStatus,
    },
  }).catch(() => {})

  // P1-3 修复（2026-07-19）：移除 syncSkillUsedByAgents 调用。
  //   原因 1：syncSkillUsedByAgents 内部查 prisma.skillBinding（agent 级绑定），
  //           但本函数触发点是 ProjectSkillBinding（项目级绑定）创建，
  //           查错表导致 usedByAgents JSON 永远反映不到项目级绑定。
  //   原因 2：前端已改用 /api/skills/batch-bindings 直查 SkillBinding 表，
  //           usedByAgents JSON 字段弃用，不再需要后台同步。
  //   函数定义保留供 rollback.ts P0-4 修复路径继续使用。

  return {
    id: bindingId,
    skillId,
    name: skill.name,
    description: skill.description ?? "",
    approvalStatus,
    approvalCheckpointId,
    auditTraceId,
  }
}

export async function removeProjectSkillBinding(
  bindingId: string,
  projectId: string,
  workspaceId: string,
) {
  const actor = await actorFromSession()
  const auditTraceId = crypto.randomUUID()

  // 1. 校验绑定存在且同 workspace（P2.3: 排除已软删除的绑定）
  const binding = await prisma.projectSkillBinding.findFirst({
    where: { id: bindingId, deletedAt: null },
    select: { id: true, projectId: true, skillId: true, workspaceId: true },
  })
  if (!binding) {
    throw new Error(`ProjectSkillBinding 不存在或已软删除: ${bindingId}`)
  }
  if (binding.workspaceId !== workspaceId) {
    throw new Error("ProjectSkillBinding 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (binding.projectId !== projectId) {
    throw new Error("ProjectSkillBinding 不属于指定 Project")
  }

  // P2.3: 改软删除（原为 prisma.projectSkillBinding.delete）
  // 依据 AGENTS.md §3.5 禁止物理删除审计轨迹，保留绑定记录用于审计追溯
  // 重新绑定同一 skill 时，addProjectSkillBinding 会"复活"该记录而非新建
  await prisma.projectSkillBinding.update({
    where: { id: bindingId },
    data: { deletedAt: new Date() },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.PROJECT_SKILL_UNBOUND,
    targetType: "skill",
    targetId: bindingId,
    detail: `解绑项目技能 (project: ${projectId}, skill: ${binding.skillId})`,
    riskLevel: "low",
    workspaceId,
    traceId: auditTraceId,
    contextSnapshot: {
      projectId,
      skillId: binding.skillId,
      softDeleted: true,
    },
  }).catch(() => {})

  return { ok: true, auditTraceId, softDeleted: true }
}

/**
 * 审批通过：pending → approved（v3.44.03-dev 治理对齐 SkillBindingService.approveBinding）
 *
 * @param checkpointId L4 绑定创建时的 ApprovalCheckpoint ID
 * @param approvedBy 审批人
 */
export async function approveProjectSkillBinding(
  checkpointId: string,
  approvedBy: string,
): Promise<{
  bindingId: string
  projectId: string
  skillId: string
  approvalStatus: string
}> {
  // P1-3 修复：加 deletedAt: null 过滤，防止对已软删除的 binding 执行审批通过
  const binding = await prisma.projectSkillBinding.findFirst({
    where: { approvalCheckpointId: checkpointId, approvalStatus: "pending", deletedAt: null },
  })
  if (!binding) {
    throw new Error(
      `未找到 checkpointId=${checkpointId} 对应的 pending ProjectSkillBinding（或已软删除）`,
    )
  }

  await prisma.projectSkillBinding.update({
    where: { id: binding.id },
    data: {
      approvalStatus: "approved",
      approvedAt: new Date(),
      approvedBy,
    },
  })

  await writeAuditLog({
    actor: approvedBy,
    action: "skill.binding.approved",
    targetType: "project_skill_binding",
    targetId: binding.id,
    detail: `L4 Project Skill 绑定审批通过，恢复为可调度状态 (project: ${binding.projectId}, skill: ${binding.skillId})`,
    riskLevel: "high",
    workspaceId: binding.workspaceId,
    traceId: crypto.randomUUID(),
    contextSnapshot: {
      projectId: binding.projectId,
      skillId: binding.skillId,
      checkpointId,
    },
  }).catch(() => {})

  return {
    bindingId: binding.id,
    projectId: binding.projectId,
    skillId: binding.skillId,
    approvalStatus: "approved",
  }
}

/**
 * 审批拒绝：pending → rejected（v3.44.03-dev 治理对齐 SkillBindingService.rejectBinding）
 */
export async function rejectProjectSkillBinding(
  checkpointId: string,
  rejectedBy: string,
  reason?: string,
): Promise<{
  bindingId: string
  projectId: string
  skillId: string
  approvalStatus: string
}> {
  // P1-4 修复：加 deletedAt: null 过滤，防止对已软删除的 binding 执行拒绝操作
  const binding = await prisma.projectSkillBinding.findFirst({
    where: { approvalCheckpointId: checkpointId, approvalStatus: "pending", deletedAt: null },
  })
  if (!binding) {
    throw new Error(
      `未找到 checkpointId=${checkpointId} 对应的 pending ProjectSkillBinding（或已软删除）`,
    )
  }

  await prisma.projectSkillBinding.update({
    where: { id: binding.id },
    data: {
      approvalStatus: "rejected",
      approvedBy: rejectedBy,
    },
  })

  await writeAuditLog({
    actor: rejectedBy,
    action: "skill.binding.rejected",
    targetType: "project_skill_binding",
    targetId: binding.id,
    detail: `L4 Project Skill 绑定审批被拒绝 (project: ${binding.projectId}, skill: ${binding.skillId})${
      reason ? `，原因：${reason.slice(0, 100)}` : ""
    }`,
    riskLevel: "high",
    workspaceId: binding.workspaceId,
    traceId: crypto.randomUUID(),
    contextSnapshot: {
      projectId: binding.projectId,
      skillId: binding.skillId,
      checkpointId,
      reason: reason ?? null,
    },
  }).catch(() => {})

  return {
    bindingId: binding.id,
    projectId: binding.projectId,
    skillId: binding.skillId,
    approvalStatus: "rejected",
  }
}

// ─── ProjectPriorityLink（优先连接，R-05a 前为 ProjectConnectorPolicy）────────────────────────

export async function addProjectConnector(
  projectId: string,
  workspaceId: string,
  data: { title: string; url: string; connectorId?: string },
) {
  const actor = await actorFromSession()
  const connector = await prisma.projectPriorityLink.create({
    data: { projectId, workspaceId, title: data.title, url: data.url, connectorId: data.connectorId ?? null },
  })

  void writeAuditLog({
    actor,
    action: AuditAction.PROJECT_CONNECTOR_ADDED,
    targetType: "connector",
    targetId: connector.id,
    detail: `添加优先连接: ${data.title}`,
    riskLevel: "low",
    workspaceId,
  })

  return {
    id: connector.id,
    title: connector.title,
    url: connector.url,
    connectorId: connector.connectorId,
  }
}

export async function removeProjectConnector(
  connectorId: string,
  projectId: string,
  workspaceId: string,
) {
  const actor = await actorFromSession()

  // P2.3: 校验连接存在且未软删除
  const link = await prisma.projectPriorityLink.findFirst({
    where: { id: connectorId, deletedAt: null },
    select: { id: true, projectId: true, workspaceId: true, title: true },
  })
  if (!link) {
    throw new Error(`ProjectPriorityLink 不存在或已软删除: ${connectorId}`)
  }
  if (link.workspaceId !== workspaceId) {
    throw new Error("ProjectPriorityLink 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (link.projectId !== projectId) {
    throw new Error("ProjectPriorityLink 不属于指定 Project")
  }

  // P2.3: 改软删除（原为 prisma.projectPriorityLink.delete）
  // 依据 AGENTS.md §3.5 禁止物理删除审计轨迹
  await prisma.projectPriorityLink.update({
    where: { id: connectorId },
    data: { deletedAt: new Date() },
  })

  void writeAuditLog({
    actor,
    action: AuditAction.PROJECT_CONNECTOR_REMOVED,
    targetType: "connector",
    targetId: connectorId,
    detail: `移除优先连接: ${link.title}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: {
      projectId,
      connectorId,
      title: link.title,
      softDeleted: true,
    },
  })

  return { ok: true }
}
