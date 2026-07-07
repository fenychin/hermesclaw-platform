/**
 * P1-3：按 skillId 查询关联连接器及其实时租约状态
 *
 * 设计依据：AGENTS.md §3.4 ConnectorLease 契约 + §3.6 RuntimeHeartbeat
 * 数据源：
 *   1. manifest YAML 的 dependencies 字段（结构化声明）
 *   2. Connector 表（连接器配置）
 *   3. ConnectorLease 表（实时租约状态）
 *
 * 返回：每个依赖项的 label、required、connectorId/skillId、
 *       以及实时状态（active/expired/revoked/unknown）
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import * as fs from "fs"
import * as path from "path"
import * as yaml from "js-yaml"

type RouteParams = { params: Promise<{ id: string }> }

interface SkillDependency {
  connectorId?: string
  skillId?: string
  label: string
  required: boolean
}

interface ConnectorStatus {
  id: string
  label: string
  required: boolean
  type: "connector" | "skill"
  status: "active" | "expired" | "revoked" | "unknown" | "not-configured"
  leaseExpiresAt?: string | null
  lastUsedAt?: string | null
}

/**
 * 从 manifest 文件读取 skill 的 dependencies 字段。
 * manifest 路径推断：industry-packs/<pack>/skills/<skillId>.yaml
 */
function readSkillDependencies(skillId: string): SkillDependency[] {
  // 去除 workspace 前缀（如 ws-1:quote-gen → quote-gen）
  const cleanId = skillId.includes(":") ? skillId.split(":").pop()! : skillId

  // 查找 industry-packs/*/skills/{cleanId}.yaml
  const skillsRoot = path.join(process.cwd(), "industry-packs")
  if (!fs.existsSync(skillsRoot)) return []

  const packs = fs.readdirSync(skillsRoot)
  for (const pack of packs) {
    const manifestPath = path.join(skillsRoot, pack, "skills", `${cleanId}.yaml`)
    if (fs.existsSync(manifestPath)) {
      try {
        const content = fs.readFileSync(manifestPath, "utf-8")
        const manifest = yaml.load(content) as Record<string, unknown>
        const deps = manifest.dependencies
        if (Array.isArray(deps)) {
          return deps as SkillDependency[]
        }
        return []
      } catch (err) {
        logger.warn(`[skills/connectors] 解析 manifest 失败: ${manifestPath}`, {
          error: err instanceof Error ? err.message : String(err),
        })
        return []
      }
    }
  }
  return []
}

export const GET = withRBAC<RouteParams>(async (req: Request, ctx: WorkspaceContext, { params }) => {
  const { id } = await params

  // 简单校验 skill 存在且属于当前 workspace
  const skill = await prisma.skill.findUnique({ where: { id } })
  if (!skill) return errorResponse("技能不存在", 404)
  if (skill.workspaceId !== ctx.workspaceId) return errorResponse("无权访问该技能", 403)

  // 1. 从 manifest 读取 dependencies 声明
  const dependencies = readSkillDependencies(id)
  if (dependencies.length === 0) {
    return successResponse({
      skillId: id,
      dependencies: [],
      summary: { total: 0, active: 0, expired: 0, notConfigured: 0 },
    })
  }

  // 2. 对每个 connectorId，查询 Connector 表和 ConnectorLease 表
  const connectorDeps = dependencies.filter((d) => d.connectorId)
  const skillDeps = dependencies.filter((d) => d.skillId)

  // 查询所有相关 Connector 记录
  const connectorIds = connectorDeps.map((d) => d.connectorId!)
  const connectors = connectorIds.length > 0
    ? await prisma.connector.findMany({
        where: {
          OR: [
            { id: { in: connectorIds } },
            { type: { in: connectorIds } },
          ],
          workspaceId: ctx.workspaceId,
        },
        include: {
          leases: {
            where: { status: "active" },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      })
    : []

  // 查询所有相关 Skill 记录（依赖的其他技能）
  const skillIds = skillDeps.map((d) => d.skillId!)
  const relatedSkills = skillIds.length > 0
    ? await prisma.skill.findMany({
        where: {
          OR: [
            { id: { in: skillIds } },
            { name: { in: skillIds } },
          ],
          workspaceId: ctx.workspaceId,
        },
        select: { id: true, name: true, status: true },
      })
    : []

  // 3. 组装状态
  const statuses: ConnectorStatus[] = []

  for (const dep of connectorDeps) {
    const connector = connectors.find(
      (c) => c.id === dep.connectorId || c.type === dep.connectorId
    )
    if (!connector) {
      statuses.push({
        id: dep.connectorId!,
        label: dep.label,
        required: dep.required,
        type: "connector",
        status: "not-configured",
      })
      continue
    }

    const activeLease = connector.leases?.[0]
    let status: ConnectorStatus["status"] = "unknown"
    let leaseExpiresAt: string | null = null

    if (activeLease) {
      status = "active"
      leaseExpiresAt = activeLease.expiresAt?.toISOString() ?? null
    } else {
      status = "unknown"
    }

    statuses.push({
      id: connector.id,
      label: dep.label,
      required: dep.required,
      type: "connector",
      status,
      leaseExpiresAt,
      lastUsedAt: connector.lastUsedAt?.toISOString() ?? null,
    })
  }

  for (const dep of skillDeps) {
    const relatedSkill = relatedSkills.find(
      (s) => s.id === dep.skillId || s.name === dep.skillId
    )
    statuses.push({
      id: dep.skillId!,
      label: dep.label,
      required: dep.required,
      type: "skill",
      status: relatedSkill
        ? relatedSkill.status === "active" ? "active" : "revoked"
        : "not-configured",
    })
  }

  // 4. 汇总统计
  const summary = {
    total: statuses.length,
    active: statuses.filter((s) => s.status === "active").length,
    expired: statuses.filter((s) => s.status === "expired").length,
    notConfigured: statuses.filter((s) => s.status === "not-configured").length,
  }

  return successResponse({
    skillId: id,
    dependencies: statuses,
    summary,
  })
}, "VIEWER")
