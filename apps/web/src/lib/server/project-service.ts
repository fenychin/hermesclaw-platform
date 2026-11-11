/**
 * Project Service — 项目列表与创建
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { stringifyJsonField } from "@/lib/api-utils"
import { auditedWrite } from "@/lib/server/audited-write"
import { isAdmin, type WorkspaceRole } from "@/lib/workspace-roles"
import { ensureProjectMembers } from "@/lib/server/project-member-service"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { z } from "zod"
import type { ProjectCreateSchema } from "@/lib/server/validators"

/** 列表查看者身份：workspace MEMBER/VIEWER 仅可见自己被拉入的项目（管理员豁免） */
export interface ProjectViewer {
  userId?: string
  role?: WorkspaceRole
}

function memberOnlyFilter(viewer: ProjectViewer | undefined): Record<string, unknown> | null {
  if (!viewer?.userId || !viewer.role) return null
  if (isAdmin(viewer.role)) return null
  return { members: { some: { memberType: "USER", userId: viewer.userId } } }
}

export async function listProjects(workspaceId: string, status: string, page: number, limit: number, viewer?: ProjectViewer) {
  const where: Record<string, unknown> = { workspaceId, deletedAt: null }
  // P0-2（2026-10-29 审查修复）：显式 status 精确过滤；未指定时默认排除 archived（软删除置 archived），
  //   修复「设置弹窗改状态后项目从列表消失」——active/completed/on-hold/failed 均正常可见
  if (status) where.status = status
  else where.status = { not: "archived" }
  const memberFilter = memberOnlyFilter(viewer)
  if (memberFilter) Object.assign(where, memberFilter)
  const [projects, total] = await Promise.all([
    prisma.project.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }),
    prisma.project.count({ where }),
  ])

  // P2 兜底查询收窄（第三波 2026-07-20）：
  //   - 原实现：take: 2000 全 workspace 扫表 + JS 层 JSON.parse(inputContext) + input.includes(projectId) 模糊匹配
  //     性能 N×M（projects.length × 2000），且 LIKE 文本匹配有误命中风险
  //   - 新实现：用 projectId: { in: [...] } 单次精确查询，按 projectId 分组聚合
  //   - 前置条件：用户需运行 backfill-workflow-run-project-id.ts --apply 回填历史数据
  const projectIds = projects.map((p: { id: string }) => p.id)
  const [runs, tasks] = await Promise.all([
    projectIds.length > 0
      ? prisma.workflowRun.findMany({
          where: { workspaceId, projectId: { in: projectIds } },
          orderBy: { createdAt: "desc" },
          take: 500,
          select: { id: true, projectId: true, createdAt: true },
        })
      : Promise.resolve([]),
    projectIds.length > 0
      ? prisma.task.findMany({
          where: { workspaceId, projectId: { in: projectIds } },
          select: { projectId: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 500,
        })
      : Promise.resolve([]),
  ])

  // 按 projectId 建立索引（runs 已按 createdAt desc 排序，首次 push 即为最新）
  const runsByProject = new Map<string, { runCount: number; workflowRunIds: string[]; lastRunTime: number }>()
  for (const r of runs) {
    if (!r.projectId) continue
    const e = runsByProject.get(r.projectId) ?? { runCount: 0, workflowRunIds: [], lastRunTime: 0 }
    e.runCount++
    e.workflowRunIds.push(r.id)
    const t = r.createdAt.getTime()
    if (t > e.lastRunTime) e.lastRunTime = t
    runsByProject.set(r.projectId, e)
  }
  const taskTimeByProject = new Map<string, number>()
  for (const t of tasks) {
    if (!t.projectId) continue
    const ts = t.createdAt.getTime()
    const prev = taskTimeByProject.get(t.projectId) ?? 0
    if (ts > prev) taskTimeByProject.set(t.projectId, ts)
  }

  // 2026-10-15：真实成员计数（此前为伪造值 activeAgents.length+1），单次 groupBy 防止 N+1
  const memberCountByProject = new Map<string, number>()
  if (projectIds.length > 0) {
    const counts = await prisma.projectMember.groupBy({
      by: ["projectId"],
      where: { workspaceId, projectId: { in: projectIds } },
      _count: { projectId: true },
    })
    for (const c of counts) memberCountByProject.set(c.projectId, c._count.projectId)
  }

  // P0-1（2026-10-29 审查修复）：activeAgents 解析为真实 {id,name}。
  //   新建弹窗起存智能体 ID（真实 Agent 记录）；历史行存的可能是名字串（"Quincy" 等），
  //   先按 ID 精确匹配、未命中再按名字补配一次；两者皆不命中的条目直接丢弃——
  //   卡片只渲染真实存在的智能体，不再无中生有展示虚构名字。
  const rawAgentsByProject = new Map<string, string[]>()
  const agentRefSet = new Set<string>()
  for (const p of projects) {
    let refs: string[] = []
    try {
      const arr: unknown = JSON.parse(p.activeAgents || "[]")
      if (Array.isArray(arr)) refs = arr.filter((x): x is string => typeof x === "string" && x.length > 0)
    } catch {}
    rawAgentsByProject.set(p.id, refs)
    for (const ref of refs) agentRefSet.add(ref)
  }
  const agentNameById = new Map<string, string>()
  const agentIdByName = new Map<string, string>()
  if (agentRefSet.size > 0) {
    const refs = [...agentRefSet]
    // 一次查询覆盖两种历史形态：id 命中（新数据）+ name 命中（旧名字串 hack 数据）
    const agentRows = await prisma.agent.findMany({
      where: { workspaceId, OR: [{ id: { in: refs } }, { name: { in: refs } }] },
      select: { id: true, name: true },
    })
    for (const a of agentRows) {
      agentNameById.set(a.id, a.name)
      agentIdByName.set(a.name.toLowerCase(), a.id)
    }
  }
  const resolveAgents = (projectId: string): { id: string; name: string }[] => {
    const resolved: { id: string; name: string }[] = []
    const seen = new Set<string>()
    for (const ref of rawAgentsByProject.get(projectId) ?? []) {
      let id: string | undefined
      let name: string | undefined
      if (agentNameById.has(ref)) {
        id = ref
        name = agentNameById.get(ref)
      } else {
        const matchedId = agentIdByName.get(ref.toLowerCase())
        if (matchedId) {
          id = matchedId
          name = ref
        }
      }
      if (!id || !name || seen.has(id)) continue
      seen.add(id)
      resolved.push({ id, name })
    }
    return resolved
  }

  const processed = projects.map((project) => {
    const entry = runsByProject.get(project.id)
    const runCount = entry?.runCount ?? 0
    const workflowRunIds = entry?.workflowRunIds.slice(0, 50) ?? []
    const runLatest = entry?.lastRunTime ?? 0
    const taskLatest = taskTimeByProject.get(project.id) ?? 0
    const lastRunTime = Math.max(project.updatedAt.getTime(), runLatest, taskLatest)

    let agents: unknown[] = [], tags: unknown[] = []
    try { agents = JSON.parse(project.activeAgents || "[]") } catch {}
    try { tags = JSON.parse(project.tags || "[]") } catch {}
    // workflowRunIds 按 runs 查询的 createdAt desc 顺序收集，截断至最近 50 个
    // 用于前端抽屉调用 /api/projects/[id]/receipts 聚合查询
    // P1-5/P2-11（2026-10-29）：回传 industryId / description，前端停止从 tags 反推行业、
    //   description 优先独立列（历史行迁移已回填，productLine 仅作旧数据兜底）
    return { id: project.id, name: project.name, description: project.description || project.productLine || "", industryId: project.industryId || null, agents: resolveAgents(project.id), productLine: project.productLine || "", status: project.status, createdAt: project.createdAt.toISOString(), updatedAt: project.updatedAt.toISOString(), memberCount: memberCountByProject.get(project.id) ?? 0, workflowRunCount: runCount, workflowRunIds, lastActivityAt: new Date(lastRunTime).toISOString(), tags, owner: project.owner, country: project.country, relatedClient: project.relatedClient }
  })
  return { projects: processed, total, page, limit }
}

/**
 * P2.2 R-03 软删除治理视图 — 列出已归档（软删除）项目，供管理后台审计追溯
 *
 * 仅返回 deletedAt 非 null 的项目，按 deletedAt desc 排序。
 * 与 listProjects 的区别：
 *   - 不应用 deletedAt: null 过滤（反而要求 deletedAt 非 null）
 *   - 不查询关联 WorkflowRun/Task（仅基础元数据 + 软删除时间）
 *   - 仅 ADMIN/OWNER 角色可访问（由路由层 withRBAC 强制）
 */
export async function listArchivedProjects(workspaceId: string, page: number, limit: number, viewer?: ProjectViewer) {
  const where: Record<string, unknown> = { workspaceId, deletedAt: { not: null } }
  const memberFilter = memberOnlyFilter(viewer)
  if (memberFilter) Object.assign(where, memberFilter)
  const [projects, total] = await Promise.all([
    prisma.project.findMany({
      where,
      orderBy: { deletedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        owner: true,
        relatedClient: true,
        country: true,
        productLine: true,
        tags: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
      },
    }),
    prisma.project.count({ where }),
  ])

  const processed = projects.map((project) => {
    let tags: unknown[] = []
    try { tags = JSON.parse(project.tags || "[]") } catch {}
    return {
      id: project.id,
      name: project.name,
      type: project.type,
      status: project.status,
      owner: project.owner,
      relatedClient: project.relatedClient,
      country: project.country,
      productLine: project.productLine,
      tags,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
      deletedAt: project.deletedAt?.toISOString() ?? null,
    }
  })

  return { projects: processed, total, page, limit }
}

/**
 * 校验 project 属于指定 workspace（防越权）
 * 返回该 project 关联的 workflowRunIds（按 createdAt desc，上限 50）
 *
 * P2 兜底查询收窄（第三波 2026-07-20）：
 *   - 原 R-02 实现：精确查询命中即返回，否则兜底扫 workspace 下 2000 条 + JS 层 JSON 路径匹配
 *   - 新实现：精确 projectId 查询，移除兜底扫表（前置条件：用户已运行回填脚本）
 *   - SQL 层一次性过滤 workspaceId + deletedAt，避免跨租户数据被读取到 JS 层
 */
export async function getProjectWorkflowRunIds(workspaceId: string, projectId: string): Promise<{ ok: true; workflowRunIds: string[] } | { ok: false; reason: "not_found" | "forbidden" }> {
  // SQL 层直接过滤 workspaceId + deletedAt，避免读取跨租户/软删除项目
  const project = await prisma.project.findFirst({
    where: { id: projectId, workspaceId, deletedAt: null },
    select: { id: true },
  })
  if (!project) return { ok: false, reason: "not_found" }

  // 精确 projectId 查询（前置条件：用户已运行 backfill-workflow-run-project-id.ts --apply）
  const runs = await prisma.workflowRun.findMany({
    where: { workspaceId, projectId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true },
  })
  return { ok: true, workflowRunIds: runs.map(r => r.id) }
}

export async function createProject(workspaceId: string, body: z.infer<typeof ProjectCreateSchema>, actor: string, creator?: { userId?: string }) {
  const projectId = crypto.randomUUID()
  logger.info("[project-service] createProject 开始", { workspaceId, name: body.name, type: body.type, actor })
  const project = await auditedWrite({ actor, action: AuditAction.PROJECT_CREATED, targetType: "project", targetId: projectId, detail: `创建项目空间: ${body.name}`, riskLevel: "low", workspaceId, automationLevel: "L2", triggeredBy: "user" }, () => prisma.project.create({ data: { id: projectId, workspaceId, name: body.name, type: body.type, status: body.status, owner: body.owner, relatedClient: body.relatedClient, country: body.country, industryId: body.industryId, description: body.description, productLine: body.productLine, activeAgents: stringifyJsonField(body.activeAgents), riskPoints: stringifyJsonField(body.riskPoints), nextActions: stringifyJsonField(body.nextActions), tags: stringifyJsonField(body.tags) } }))
  // 2026-10-15 项目多用户协作：创建者即群主（OWNER），activeAgents 同步落为 AGENT 型成员。
  // 智能体仅补录属于本 workspace 的，防跨租户脏数据；唯一键冲突幂等跳过。
  try {
    const members: Array<{ memberType: "USER" | "AGENT"; userId?: string; agentId?: string; role: string; addedBy: string }> = []
    if (creator?.userId) members.push({ memberType: "USER", userId: creator.userId, role: "OWNER", addedBy: actor })
    const agentIds = Array.isArray(body.activeAgents) ? body.activeAgents : []
    if (agentIds.length > 0) {
      const agents = await prisma.agent.findMany({ where: { id: { in: agentIds }, workspaceId }, select: { id: true } })
      for (const a of agents) members.push({ memberType: "AGENT", agentId: a.id, role: "MEMBER", addedBy: actor })
    }
    if (members.length > 0) await ensureProjectMembers(projectId, workspaceId, members)
  } catch (err) {
    logger.warn("[project-service] 项目成员补录失败（不阻断创建）", { projectId, error: err instanceof Error ? err.message : String(err) })
  }
  try { await prisma.memory.create({ data: { id: crypto.randomUUID(), workspaceId, type: "mid", content: `项目空间「${body.name}」创建于 ${new Date().toISOString()}`, summary: `项目 ${body.name} 初始化`, source: "project.create", projectId, confidence: 1.0, tags: stringifyJsonField(["project-init", body.type]) } }) } catch {}
  logger.info("[project-service] createProject 成功", { projectId, name: body.name })
  return project
}
