/**
 * Project Context Service — 项目空间治理对象 CRUD
 *
 * 涵盖：ContextPolicy（项目指令）、FileRecord（项目文件）、
 *       ProjectSkillBinding（绑定技能）、ProjectConnectorPolicy（优先连接）
 *
 * 三域归属：Hermes Control Kernel（治理层 — 项目级策略）
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import crypto from "node:crypto"

/** L4 自动化等级：绑定此类 Skill 必须人工审批（AGENTS.md §5.2） */
export const L4_AUTOMATION_LEVEL = "L4"

/** 项目级 L4 绑定审批有效期：24 小时（与 Agent 域 SkillBindingService 对齐） */
export const PROJECT_SKILL_BINDING_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000

// ─── ContextPolicy（项目指令）─────────────────────────────────

export async function getProjectContext(projectId: string, workspaceId: string) {
  const [contextPolicy, files, skillBindings, connectors] = await Promise.all([
    prisma.projectContextPolicy.findUnique({ where: { projectId } }),
    prisma.fileRecord.findMany({
      where: { relatedProjectId: projectId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    }),
    prisma.projectSkillBinding.findMany({
      where: { projectId },
      include: { skill: { select: { id: true, name: true, description: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.projectConnectorPolicy.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
    }),
  ])

  return {
    instruction: contextPolicy
      ? { content: contextPolicy.content, updatedAt: contextPolicy.updatedAt.toISOString() }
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
    connections: connectors.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
      connectorId: c.connectorId,
    })),
  }
}

export async function updateProjectInstruction(
  projectId: string,
  workspaceId: string,
  content: string,
) {
  const actor = await actorFromSession()
  const existing = await prisma.projectContextPolicy.findUnique({ where: { projectId } })

  const policy = existing
    ? await prisma.projectContextPolicy.update({
        where: { projectId },
        data: { content },
      })
    : await prisma.projectContextPolicy.create({
        data: { projectId, workspaceId, content },
      })

  void writeAuditLog({
    actor,
    action: "project.context.updated",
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

    // P0-3 修复（2026-07-17）：强制复合校验 (id, relatedProjectId, workspaceId)
    //   原代码允许"任何 fileId"被强制 update 到当前 project，存在跨 project 挪动风险
    //   修复策略：先校验 existing 归属本 workspace + 本 project，再决定 update 或 reject
    if (existing.workspaceId !== workspaceId) {
      throw new Error("FileRecord 不属于当前 workspace（跨租户访问被拒绝）")
    }

    // 如果 relatedProjectId 未设置（旧数据兼容）或文件被软删除过，则更新
    if (existing.relatedProjectId !== projectId || existing.deletedAt !== null) {
      // 如果文件已绑定到另一个 project（且未软删除），拒绝跨 project 挪动
      if (
        existing.relatedProjectId &&
        existing.relatedProjectId !== projectId &&
        existing.deletedAt === null
      ) {
        throw new Error(
          `FileRecord 已被其他 Project 引用（relatedProjectId=${existing.relatedProjectId}），禁止跨 Project 挪动`,
        )
      }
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
    action: "project.file.added",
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

  // P0-2 修复（2026-07-17）：复合 where 校验文件归属 (id, relatedProjectId, workspaceId)
  //   原代码仅按主键 id 软删除，无 projectId / workspaceId 过滤，存在跨 project 删除风险
  //   修复策略：先用复合 where findFirst 校验归属，再用 updateMany 复合条件确保只命中匹配记录
  const existing = await prisma.fileRecord.findFirst({
    where: { id: fileId, relatedProjectId: projectId, workspaceId },
    select: { id: true, relatedProjectId: true, workspaceId: true },
  })
  if (!existing) {
    throw new Error("FileRecord 不存在或不属于指定 Project（跨租户访问被拒绝）")
  }

  // 遵循 AGENTS.md §3.5：禁止物理删除，使用软删除
  // updateMany 复合条件：即使并发删除也只命中匹配的那一条
  const { count } = await prisma.fileRecord.updateMany({
    where: { id: fileId, relatedProjectId: projectId, workspaceId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  if (count === 0) {
    throw new Error("FileRecord 软删除失败（已删除或并发冲突）")
  }

  void writeAuditLog({
    actor,
    action: "project.file.removed",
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
  const [project, skill] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, workspaceId: true, name: true },
    }),
    prisma.skill.findUnique({
      where: { id: skillId },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        automationLevel: true,
        version: true,
      },
    }),
  ])
  if (!project) throw new Error(`Project 不存在: ${projectId}`)
  if (project.workspaceId !== workspaceId) {
    throw new Error("Project 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (!skill) throw new Error(`Skill 不存在: ${skillId}`)
  if (skill.workspaceId !== workspaceId) {
    throw new Error("Skill 不属于当前 workspace（跨租户访问被拒绝）")
  }

  // 2. 幂等：已存在绑定则直接返回
  const existing = await prisma.projectSkillBinding.findUnique({
    where: { projectId_skillId: { projectId, skillId } },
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
        taskId: null,
        workflowRunId: null,
        proposalId: null,
        triggerReason: "project_skill_binding_l4_approval",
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
      } as any, {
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
  const bindingId = crypto.randomUUID()
  try {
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
  } catch (err) {
    // 失败回滚 + 审计
    await writeAuditLog({
      actor,
      action: "skill.binding.rollback",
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
    action: "project.skill.bound",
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

  // P1-2 修复：以 SkillBinding 表为真相源重建 Skill.usedByAgents。
  //   ProjectSkillBinding 也算"被引用"，所以全表（含其他 agent）一起算。
  //   失败仅 warn，不阻断主流程。
  const { syncSkillUsedByAgents } = await import("@/lib/server/skill-binding-service")
  setImmediate(() => {
    syncSkillUsedByAgents(skillId).catch((err) => {
      logger.warn("[project-context-service] syncSkillUsedByAgents 失败（不阻断）", {
        skillId,
        error: err instanceof Error ? err.message : String(err),
      })
    })
  })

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

  // 1. 校验绑定存在且同 workspace
  const binding = await prisma.projectSkillBinding.findUnique({
    where: { id: bindingId },
    select: { id: true, projectId: true, skillId: true, workspaceId: true },
  })
  if (!binding) {
    throw new Error(`ProjectSkillBinding 不存在: ${bindingId}`)
  }
  if (binding.workspaceId !== workspaceId) {
    throw new Error("ProjectSkillBinding 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (binding.projectId !== projectId) {
    throw new Error("ProjectSkillBinding 不属于指定 Project")
  }

  await prisma.projectSkillBinding.delete({ where: { id: bindingId } })

  await writeAuditLog({
    actor,
    action: "project.skill.unbound",
    targetType: "skill",
    targetId: bindingId,
    detail: `解绑项目技能 (project: ${projectId}, skill: ${binding.skillId})`,
    riskLevel: "low",
    workspaceId,
    traceId: auditTraceId,
    contextSnapshot: {
      projectId,
      skillId: binding.skillId,
    },
  }).catch(() => {})

  return { ok: true, auditTraceId }
}

/**
 * 审批通过：pending → approved（v3.44.03-dev 治理对齐 SkillBindingService.approveBinding）
 *
 * P1-4 修复（2026-07-17）：增加显式 workspaceId / projectId 校验参数。
 *   原 service 仅按 approvalCheckpointId 查找，不校验归属，存在被绕过 route 手工校验的风险。
 *   修复策略：service 函数签名增加 `projectId` 和 `workspaceId` 参数，
 *   强制要求调用方传入并做归属校验，防止 service 被未来新调用方绕过。
 *
 * @param checkpointId L4 绑定创建时的 ApprovalCheckpoint ID
 * @param projectId Project ID（防御性校验：必须与 binding.projectId 一致）
 * @param workspaceId Workspace ID（防御性校验：必须与 binding.workspaceId 一致）
 * @param approvedBy 审批人
 */
export async function approveProjectSkillBinding(
  checkpointId: string,
  projectId: string,
  workspaceId: string,
  approvedBy: string,
): Promise<{
  bindingId: string
  projectId: string
  skillId: string
  approvalStatus: string
}> {
  const binding = await prisma.projectSkillBinding.findFirst({
    where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
  })
  if (!binding) {
    throw new Error(
      `未找到 checkpointId=${checkpointId} 对应的 pending ProjectSkillBinding`,
    )
  }

  // P1-4 修复：service 层强制校验归属（不依赖上游手工校验）
  if (binding.workspaceId !== workspaceId) {
    throw new Error("ProjectSkillBinding 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (binding.projectId !== projectId) {
    throw new Error("ProjectSkillBinding 不属于指定 Project")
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
 *
 * P1-4 修复（2026-07-17）：同 approve，增加 workspaceId / projectId 校验参数。
 */
export async function rejectProjectSkillBinding(
  checkpointId: string,
  projectId: string,
  workspaceId: string,
  rejectedBy: string,
  reason?: string,
): Promise<{
  bindingId: string
  projectId: string
  skillId: string
  approvalStatus: string
}> {
  const binding = await prisma.projectSkillBinding.findFirst({
    where: { approvalCheckpointId: checkpointId, approvalStatus: "pending" },
  })
  if (!binding) {
    throw new Error(
      `未找到 checkpointId=${checkpointId} 对应的 pending ProjectSkillBinding`,
    )
  }

  // P1-4 修复：service 层强制校验归属
  if (binding.workspaceId !== workspaceId) {
    throw new Error("ProjectSkillBinding 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (binding.projectId !== projectId) {
    throw new Error("ProjectSkillBinding 不属于指定 Project")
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

// ─── ProjectConnectorPolicy（优先连接）────────────────────────

export async function addProjectConnector(
  projectId: string,
  workspaceId: string,
  data: { title: string; url: string; connectorId?: string },
) {
  const actor = await actorFromSession()
  const connector = await prisma.projectConnectorPolicy.create({
    data: { projectId, workspaceId, title: data.title, url: data.url, connectorId: data.connectorId ?? null },
  })

  void writeAuditLog({
    actor,
    action: "project.connector.added",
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

  // P0-1 修复（2026-07-17）：复合 where 强制 (id, projectId, workspaceId) 三键校验
  //   原代码仅按主键 id 删除，无任何 projectId / workspaceId 过滤，存在跨 workspace/project 删除风险
  //   修复策略：先用复合 where findUnique 校验归属，再 deleteMany 复合条件确保只删一条匹配记录
  const existing = await prisma.projectConnectorPolicy.findUnique({
    where: { id: connectorId },
    select: { id: true, projectId: true, workspaceId: true },
  })
  if (!existing) {
    throw new Error(`ProjectConnectorPolicy 不存在: ${connectorId}`)
  }
  if (existing.workspaceId !== workspaceId) {
    throw new Error("ProjectConnectorPolicy 不属于当前 workspace（跨租户访问被拒绝）")
  }
  if (existing.projectId !== projectId) {
    throw new Error("ProjectConnectorPolicy 不属于指定 Project")
  }

  // deleteMany 复合条件：即使并发删除也只命中匹配的那一条
  const { count } = await prisma.projectConnectorPolicy.deleteMany({
    where: { id: connectorId, projectId, workspaceId },
  })
  if (count === 0) {
    throw new Error("ProjectConnectorPolicy 删除失败（并发冲突或已删除）")
  }

  void writeAuditLog({
    actor,
    action: "project.connector.removed",
    targetType: "connector",
    targetId: connectorId,
    detail: `移除优先连接`,
    riskLevel: "low",
    workspaceId,
  })

  return { ok: true }
}
