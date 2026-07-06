/**
 * Project Service — 项目列表与创建
 */
import { prisma } from "@/lib/prisma"
import { stringifyJsonField } from "@/lib/api-utils"
import { auditedWrite } from "@/lib/server/audited-write"

export async function listProjects(workspaceId: string, status: string, page: number, limit: number) {
  const where: Record<string, unknown> = { workspaceId }
  if (status) where.status = status
  const [projects, total] = await Promise.all([
    prisma.project.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }),
    prisma.project.count({ where }),
  ])
  // 查询 workspace 下所有 workflowRun（含 id 字段，用于回执聚合）
  const runs = await prisma.workflowRun.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 2000, select: { id: true, inputContext: true, input: true, createdAt: true } })
  // 同时查询 Task 表：Agent 下发任务的 projectId 关联
  const tasks = await prisma.task.findMany({ where: { workspaceId, projectId: { not: null } }, select: { projectId: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 2000 })
  const processed = projects.map((project: any) => {
    let runCount = 0, lastRunTime = project.updatedAt.getTime()
    const workflowRunIds: string[] = []
    for (const run of runs) {
      let isMatch = false
      try { const c = (typeof run.inputContext === 'string' ? JSON.parse(run.inputContext) : run.inputContext) as any; if (c?.projectId === project.id) isMatch = true } catch {}
      if (!isMatch && run.input?.includes(project.id)) isMatch = true
      if (isMatch) {
        runCount++; workflowRunIds.push(run.id)
        const t = run.createdAt.getTime(); if (t > lastRunTime) lastRunTime = t
      }
    }
    // 统计 Task 表关联此 project 的记录数，同时更新时间戳
    for (const task of tasks) {
      if (task.projectId === project.id) {
        const t = task.createdAt.getTime()
        if (t > lastRunTime) lastRunTime = t
      }
    }
    let agents: any[] = [], tags: any[] = []
    try { agents = JSON.parse(project.activeAgents || "[]") } catch {}
    try { tags = JSON.parse(project.tags || "[]") } catch {}
    // workflowRunIds 按 runs 查询的 createdAt desc 顺序收集，截断至最近 50 个
    // 用于前端抽屉调用 /api/projects/[id]/receipts 聚合查询
    return { id: project.id, name: project.name, description: project.productLine || "", productLine: project.productLine || "", status: project.status, createdAt: project.createdAt.toISOString(), updatedAt: project.updatedAt.toISOString(), memberCount: (Array.isArray(agents) ? agents.length : 0) + 1, workflowRunCount: runCount, workflowRunIds: workflowRunIds.slice(0, 50), lastActivityAt: new Date(lastRunTime).toISOString(), tags, owner: project.owner, country: project.country, relatedClient: project.relatedClient }
  })
  return { projects: processed, total, page, limit }
}

/**
 * 校验 project 属于指定 workspace（防越权）
 * 返回该 project 关联的 workflowRunIds（按 createdAt desc，上限 50）
 */
export async function getProjectWorkflowRunIds(workspaceId: string, projectId: string): Promise<{ ok: true; workflowRunIds: string[] } | { ok: false; reason: "not_found" | "forbidden" }> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } })
  if (!project) return { ok: false, reason: "not_found" }
  if (project.workspaceId !== workspaceId) return { ok: false, reason: "forbidden" }

  const runs = await prisma.workflowRun.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 2000,
    select: { id: true, inputContext: true, input: true, createdAt: true },
  })
  const workflowRunIds: string[] = []
  for (const run of runs) {
    let isMatch = false
    try { const c = (typeof run.inputContext === "string" ? JSON.parse(run.inputContext) : run.inputContext) as any; if (c?.projectId === projectId) isMatch = true } catch {}
    if (!isMatch && run.input?.includes(projectId)) isMatch = true
    if (isMatch) workflowRunIds.push(run.id)
    if (workflowRunIds.length >= 50) break
  }
  return { ok: true, workflowRunIds }
}

export async function createProject(workspaceId: string, body: any, actor: string) {
  const projectId = crypto.randomUUID()
  const project = await auditedWrite({ actor, action: "project.created", targetType: "project", targetId: projectId, detail: `创建项目空间: ${body.name}`, riskLevel: "low", workspaceId, automationLevel: "L2", triggeredBy: "user" }, () => prisma.project.create({ data: { id: projectId, workspaceId, name: body.name, type: body.type, status: body.status, owner: body.owner, relatedClient: body.relatedClient, country: body.country, productLine: body.productLine, activeAgents: stringifyJsonField(body.activeAgents), riskPoints: stringifyJsonField(body.riskPoints), nextActions: stringifyJsonField(body.nextActions), tags: stringifyJsonField(body.tags) } }))
  try { await prisma.memory.create({ data: { id: crypto.randomUUID(), workspaceId, type: "mid", content: `项目空间「${body.name}」创建于 ${new Date().toISOString()}`, summary: `项目 ${body.name} 初始化`, source: "project.create", projectId, confidence: 1.0, tags: stringifyJsonField(["project-init", body.type]) } }) } catch {}
  return project
}
