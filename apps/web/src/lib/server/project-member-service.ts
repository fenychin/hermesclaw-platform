/**
 * 项目成员服务（2026-10-15 项目多用户协作）
 *
 * 范式对齐 workspace-member-service.ts：list / add / remove / changeRole + 审计留痕。
 * 审计动作引用 AuditAction.PROJECT_MEMBER_* 枚举（§6.2.1 注册表随首个 PR 补登 AGENTS.md），
 * 全部顶层平铺 workspaceId / targetType / targetId（§3.5 四层日志链顶层关联约定）。
 *
 * 移除策略：物理删除 + 审计留痕（对齐 workspace-member-service；审计日志为唯一追溯源，
 * 成员行不是审计轨迹，不适用 §3.5 禁止物理删除约定）。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { AuditAction, normalizeEmail } from "@orrix/agent-os/event-contracts"
import bcrypt from "bcryptjs"
import { randomBytes } from "node:crypto"
import { z } from "zod"

/** 添加成员：禁止直接授予 OWNER（群主唯一，由创建者担任 / update 转让） */
export const AddProjectMemberSchema = z
  .object({
    memberType: z.enum(["USER", "AGENT"]).default("USER"),
    userId: z.string().optional(),
    agentId: z.string().optional(),
    role: z.enum(["MEMBER", "VIEWER"]).default("MEMBER"),
  })
  .refine((v) => (v.memberType === "USER" ? Boolean(v.userId) : Boolean(v.agentId)), {
    message: "USER 类型必须提供 userId，AGENT 类型必须提供 agentId",
  })

/** 变更角色：允许 OWNER 转让（群主唯一性由服务层保证） */
export const UpdateProjectMemberSchema = z.object({ role: z.enum(["VIEWER", "MEMBER", "OWNER"]) })

/** 邮箱邀请新成员（简化版：建号即入项目，不发邮件） */
export const InviteProjectMemberSchema = z.object({
  email: z.string().email("邮箱格式不正确"),
  name: z.string().min(1).max(50).optional(),
  role: z.enum(["MEMBER", "VIEWER"]).default("MEMBER"),
})

export class ProjectMemberServiceError extends Error {
  constructor(public readonly httpStatus: number, message: string) {
    super(message)
    this.name = "ProjectMemberServiceError"
  }
}

export type ProjectMemberDTO = {
  id: string
  memberType: "USER" | "AGENT"
  role: string
  createdAt: Date
  user: { id: string; name: string | null; email: string; image: string | null } | null
  agent: { id: string; name: string; role: string; avatarColor?: string } | null
}

const memberSelect = {
  id: true,
  memberType: true,
  role: true,
  createdAt: true,
  user: { select: { id: true, name: true, email: true, image: true } },
  agent: { select: { id: true, name: true, role: true } },
} as const

export async function listProjectMembers(projectId: string, workspaceId: string) {
  const members = await prisma.projectMember.findMany({
    where: { projectId, workspaceId },
    select: memberSelect,
    orderBy: [{ role: "asc" }, { createdAt: "asc" }], // OWNER 排前（asc: OWNER < MEMBER < VIEWER 字典序恰好成立）
  })
  const items: ProjectMemberDTO[] = members.map((m) => ({
    id: m.id,
    memberType: m.memberType as "USER" | "AGENT",
    role: m.role,
    createdAt: m.createdAt,
    user: m.user ?? null,
    agent: m.agent ? { id: m.agent.id, name: m.agent.name, role: m.agent.role } : null,
  }))
  return { items }
}

/**
 * 添加成员（真人 = 本 workspace 在册用户；智能体 = 本 workspace 的 Agent）
 * 权限：调用方路由层已强制项目 OWNER（或 workspace ADMIN 豁免）。
 */
export async function addProjectMember(
  projectId: string,
  workspaceId: string,
  input: z.infer<typeof AddProjectMemberSchema>,
  actor: string,
) {
  if (input.memberType === "USER") {
    const user = await prisma.user.findUnique({ where: { id: input.userId! }, select: { id: true, email: true } })
    if (!user) throw new ProjectMemberServiceError(404, "用户不存在")
    const wsMember = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: user.id } },
      select: { id: true },
    })
    if (!wsMember) throw new ProjectMemberServiceError(404, "该用户不是当前工作空间成员，无法拉入项目")
    const dup = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.id } },
      select: { id: true },
    })
    if (dup) throw new ProjectMemberServiceError(409, "该用户已是项目成员")
    const member = await prisma.projectMember.create({
      data: { projectId, workspaceId, memberType: "USER", userId: user.id, role: input.role, addedBy: actor },
      select: memberSelect,
    })
    void writeAuditLog({
      actor, action: AuditAction.PROJECT_MEMBER_ADDED, targetType: "project_member", targetId: member.id,
      detail: `添加项目成员(用户): ${user.email} 角色 ${input.role}`, riskLevel: "low", workspaceId,
      contextSnapshot: { projectId, memberType: "USER", userId: user.id, role: input.role },
    }).catch((err) => {
      logger.error("[project-member] project.member.added 审计写入失败", { memberId: member.id, error: err instanceof Error ? err.message : String(err) })
    })
    return member
  }

  const agent = await prisma.agent.findFirst({
    where: { id: input.agentId!, workspaceId },
    select: { id: true, name: true },
  })
  if (!agent) throw new ProjectMemberServiceError(404, "智能体不存在或不属于当前工作空间")
  const dup = await prisma.projectMember.findUnique({
    where: { projectId_agentId: { projectId, agentId: agent.id } },
    select: { id: true },
  })
  if (dup) throw new ProjectMemberServiceError(409, "该智能体已是项目成员")
  const member = await prisma.projectMember.create({
    data: { projectId, workspaceId, memberType: "AGENT", agentId: agent.id, role: input.role, addedBy: actor },
    select: memberSelect,
  })
  void writeAuditLog({
    actor, action: AuditAction.PROJECT_MEMBER_ADDED, targetType: "project_member", targetId: member.id,
    detail: `添加项目成员(智能体): ${agent.name} 角色 ${input.role}`, riskLevel: "low", workspaceId,
    contextSnapshot: { projectId, memberType: "AGENT", agentId: agent.id, role: input.role },
  }).catch((err) => {
    logger.error("[project-member] project.member.added 审计写入失败", { memberId: member.id, error: err instanceof Error ? err.message : String(err) })
  })
  return member
}

/** 移出成员（保护：不可移出唯一群主，防止项目失管） */
export async function removeProjectMember(
  projectId: string,
  workspaceId: string,
  memberId: string,
  actor: string,
) {
  const member = await prisma.projectMember.findFirst({
    where: { id: memberId, projectId, workspaceId },
    select: memberSelect,
  })
  if (!member) throw new ProjectMemberServiceError(404, "项目成员不存在")
  if (member.role === "OWNER") {
    const ownerCount = await prisma.projectMember.count({ where: { projectId, role: "OWNER" } })
    if (ownerCount <= 1) throw new ProjectMemberServiceError(409, "不能移出唯一群主，请先转让群主或由工作空间管理员处理")
  }
  await prisma.projectMember.delete({ where: { id: member.id } })
  void writeAuditLog({
    actor, action: AuditAction.PROJECT_MEMBER_REMOVED, targetType: "project_member", targetId: member.id,
    detail: `移出项目成员(${member.memberType === "USER" ? "用户" : "智能体"}): ${member.user?.email ?? member.agent?.name ?? member.id}`,
    riskLevel: "medium", workspaceId,
    contextSnapshot: { projectId, memberType: member.memberType, userId: member.user?.id ?? null, agentId: member.agent?.id ?? null, role: member.role },
  }).catch((err) => {
    logger.error("[project-member] project.member.removed 审计写入失败", { memberId: member.id, error: err instanceof Error ? err.message : String(err) })
  })
  return { removed: true }
}

/** 变更项目角色（保护：不可降级唯一群主） */
export async function changeProjectMemberRole(
  projectId: string,
  workspaceId: string,
  memberId: string,
  role: string,
  actor: string,
) {
  const member = await prisma.projectMember.findFirst({
    where: { id: memberId, projectId, workspaceId },
    select: { id: true, role: true, memberType: true },
  })
  if (!member) throw new ProjectMemberServiceError(404, "项目成员不存在")
  if (member.role === "OWNER" && role !== "OWNER") {
    const ownerCount = await prisma.projectMember.count({ where: { projectId, role: "OWNER" } })
    if (ownerCount <= 1) throw new ProjectMemberServiceError(409, "不能降级唯一群主，请先将其他成员升级为群主")
  }
  const updated = await prisma.projectMember.update({ where: { id: member.id }, data: { role }, select: { id: true, role: true } })
  void writeAuditLog({
    actor, action: AuditAction.PROJECT_MEMBER_ROLE_CHANGED, targetType: "project_member", targetId: member.id,
    detail: `变更项目角色: ${member.role} → ${role}`, riskLevel: "medium", workspaceId,
    contextSnapshot: { projectId, memberType: member.memberType, from: member.role, to: role },
  }).catch((err) => {
    logger.error("[project-member] project.member.role.changed 审计写入失败", { memberId: member.id, error: err instanceof Error ? err.message : String(err) })
  })
  return updated
}

/**
 * 邮箱邀请新成员加入项目（简化版「建号即入项目」，2026-10-15 决策点 B 简化版）
 *
 * 流程：邮箱已注册 → 校验属于本 workspace（跨工作区账号拒绝接管，对齐 H-01 防护）；
 * 未注册 → 创建账号（随机初始密码一次性展示 + mustChangePassword 首登强制改密）
 *         → 加入 WorkspaceMember(MEMBER) → 加入项目。
 * 审计：建号/入 workspace 写 MEMBER_INVITE（既有注册动作），入项目由 addProjectMember 写 PROJECT_MEMBER_ADDED。
 */
export async function inviteProjectMemberByEmail(
  projectId: string,
  workspaceId: string,
  input: z.infer<typeof InviteProjectMemberSchema>,
  actor: string,
  /** 邀请人的工作空间角色（2026-10-29：ADMIN/OWNER 邀请时自动授权既有账号加入工作空间） */
  inviterWorkspaceRole?: string | null,
) {
  const email = normalizeEmail(input.email)

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  })

  let userId: string
  let accountCreated = false
  let initialPassword: string | undefined

  if (existingUser) {
    const wsMember = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
      select: { id: true },
    })
    if (!wsMember) {
      // 2026-10-29 修复死胡同（用户反馈）：邀请人本人是工作空间管理员时，此前会被
      // 「请由管理员先加入工作空间」卡住——管理员就是管理员。现改为管理员邀请时直接
      // 授权该账号加入工作空间（MEMBER，与「设置 → 团队」邀请同效同审计）；非管理员
      // 邀请时维持拦截，且错误信息明确指出入口路径。
      const inviterIsWsAdmin = ["ADMIN", "OWNER"].includes((inviterWorkspaceRole ?? "").toUpperCase())
      if (!inviterIsWsAdmin) {
        throw new ProjectMemberServiceError(
          409,
          "该邮箱已注册账号但不属于当前工作空间。为防账号接管，请由工作空间管理员在「设置 → 团队」页将其加入工作空间后，再重新发起项目邀请",
        )
      }
      try {
        await prisma.workspaceMember.create({
          data: { workspaceId, userId: existingUser.id, role: "MEMBER" },
        })
      } catch (err) {
        // 并发下唯一键冲突 = 已被同步加入，幂等继续
        if ((err as { code?: string }).code !== "P2002") throw err
      }
      void writeAuditLog({
        actor, action: AuditAction.MEMBER_INVITE, targetType: "member", targetId: existingUser.id,
        detail: `项目邀请授权既有账号加入工作空间: ${email}（邀请人为工作空间管理员，MEMBER）`, riskLevel: "medium", workspaceId,
        contextSnapshot: { projectId, via: "project-member-invite", provisionedWorkspaceMember: true },
      }).catch((err) => {
        logger.error("[project-member] member.invite 审计写入失败", { userId: existingUser.id, error: err instanceof Error ? err.message : String(err) })
      })
    }
    userId = existingUser.id
  } else {
    // 建号：随机初始密码（base64url ~16 字符），仅本次响应明文返回一次
    const saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || "10", 10)
    const generatedPassword = randomBytes(12).toString("base64url")
    const passwordHash = await bcrypt.hash(generatedPassword, saltRounds)
    const user = await prisma.user.create({
      data: {
        email,
        name: input.name?.trim() || email.split("@")[0],
        role: "member",
        status: "ACTIVE",
        password: passwordHash,
        emailVerified: new Date(),
        mustChangePassword: true,
      },
      select: { id: true },
    })
    userId = user.id
    accountCreated = true
    initialPassword = generatedPassword
    await prisma.workspaceMember.create({
      data: { workspaceId, userId, role: "MEMBER" },
    })
    void writeAuditLog({
      actor, action: AuditAction.MEMBER_INVITE, targetType: "member", targetId: userId,
      detail: `项目邀请创建新账号: ${email}（已同步加入工作空间，首登强制改密）`, riskLevel: "medium", workspaceId,
      contextSnapshot: { projectId, via: "project-member-invite", accountCreated: true },
    }).catch((err) => {
      logger.error("[project-member] member.invite 审计写入失败", { userId, error: err instanceof Error ? err.message : String(err) })
    })
  }

  // 加入项目（复用 addProjectMember：去重 409 / 审计 PROJECT_MEMBER_ADDED 齐全）
  const member = await addProjectMember(
    projectId,
    workspaceId,
    { memberType: "USER", userId, role: input.role },
    actor,
  )
  return { member, accountCreated, initialPassword }
}

/**
 * 幂等补录项目成员（createProject 与存量回填共用）
 * —— 已存在（项目+用户 / 项目+智能体 唯一键冲突）时跳过，不覆盖既有角色。
 */
export async function ensureProjectMembers(
  projectId: string,
  workspaceId: string,
  members: Array<{ memberType: "USER" | "AGENT"; userId?: string; agentId?: string; role: string; addedBy: string }>,
) {
  let created = 0
  for (const m of members) {
    const data = {
      projectId, workspaceId, memberType: m.memberType, role: m.role, addedBy: m.addedBy,
      ...(m.memberType === "USER" ? { userId: m.userId } : { agentId: m.agentId }),
    }
    try {
      await prisma.projectMember.create({ data })
      created++
    } catch {
      // 唯一键冲突 = 已存在，幂等跳过
    }
  }
  return created
}

/** 审计 actor（独立入口便于单测桩替换） */
export async function currentActor(): Promise<string> {
  return actorFromSession()
}
