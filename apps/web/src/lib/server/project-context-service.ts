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
      uploadedAt: f.createdAt.toISOString(),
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
  data: { name: string; type: string; mimeType: string; size: number; url: string },
) {
  const actor = await actorFromSession()
  const file = await prisma.fileRecord.create({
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

export async function addProjectSkillBinding(
  projectId: string,
  workspaceId: string,
  skillId: string,
) {
  const actor = await actorFromSession()

  // 校验 Skill 存在
  const skill = await prisma.skill.findUnique({
    where: { id: skillId, workspaceId },
    select: { id: true, name: true, description: true },
  })
  if (!skill) throw new Error("技能不存在或不属于当前工作空间")

  const binding = await prisma.projectSkillBinding.create({
    data: { projectId, skillId, workspaceId },
  })

  void writeAuditLog({
    actor,
    action: "project.skill.bound",
    targetType: "skill",
    targetId: skillId,
    detail: `绑定技能: ${skill.name}`,
    riskLevel: "low",
    workspaceId,
  })

  return {
    id: binding.id,
    skillId: binding.skillId,
    name: skill.name,
    description: skill.description ?? "",
  }
}

export async function removeProjectSkillBinding(
  bindingId: string,
  projectId: string,
  workspaceId: string,
) {
  const actor = await actorFromSession()
  await prisma.projectSkillBinding.delete({ where: { id: bindingId } })

  void writeAuditLog({
    actor,
    action: "project.skill.unbound",
    targetType: "skill",
    targetId: bindingId,
    detail: `解绑技能`,
    riskLevel: "low",
    workspaceId,
  })

  return { ok: true }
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
  await prisma.projectConnectorPolicy.delete({ where: { id: connectorId } })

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
