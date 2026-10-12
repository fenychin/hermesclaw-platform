import { logger } from '@/lib/logger'
import { successResponse, errorResponse, serializeSkill } from "@/lib/api-utils"
import { buildWorkspaceContext } from "@/lib/workspace"
import { withRBAC } from "@/lib/server/api-handler"
import { validateBody, SkillCreateSchema } from "@/lib/server/validators"
import type { WorkspaceContext } from "@/lib/workspace"
import { rateLimit } from "@/lib/rate-limit"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { querySkills, createSkillRecord } from "@/lib/server/skills"
import * as fs from "fs"
import * as path from "path"

/**
 * 持久化技能物理文件到 .agents/skills/<name>/SKILL.md
 *
 * 设计依据(2026-07-26):
 *   - POST /api/skills 是对话沉淀链路的入口,前端会传入 skillMdContent
 *   - 旧实现仅写 DB 字段 skillMdContent,未创建物理文件
 *   - 导致 SkillDetailPanel 文件树仅显示兜底单节点,无法展示完整文件结构
 *   - 此函数与 install/route.ts 的 copyFolderSync 行为对齐,确保
 *     GET /api/skills/[id]/file-content 能从磁盘读到真实文件
 *
 * 异常安全:物理文件写入失败仅 warn,不阻断 DB 创建(避免反向降级)。
 */
function persistSkillMdFile(skillName: string, skillMdContent: string): void {
  if (!skillMdContent) return
  try {
    const targetDir = path.join(process.cwd(), ".agents", "skills", skillName)
    fs.mkdirSync(targetDir, { recursive: true })
    const mdPath = path.join(targetDir, "SKILL.md")
    fs.writeFileSync(mdPath, skillMdContent, "utf-8")
    logger.info(`[skills/route] 物理文件已创建:${mdPath}`)
  } catch (err) {
    logger.warn(`[skills/route] 物理文件创建失败(.agents/skills/${skillName}/SKILL.md):${err instanceof Error ? err.message : "unknown"}`)
  }
}

/** GET /api/skills?page=1&pageSize=20&source=CUSTOM&statsWindowDays=30 */
export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const url = new URL(request.url)
  const page = parseInt(url.searchParams.get("page") || "1", 10)
  const pageSize = parseInt(url.searchParams.get("pageSize") || "20", 10)
  const source = url.searchParams.get("source") || undefined
  // P1-4 修复：透传统计窗口天数
  const statsWindowDaysRaw = url.searchParams.get("statsWindowDays")
  const statsWindowDays = statsWindowDaysRaw === null
    ? undefined
    : parseInt(statsWindowDaysRaw, 10)
  try {
    const result = await querySkills({
      workspaceId: ctx.workspaceId,
      page,
      pageSize,
      source,
      statsWindowDays: Number.isFinite(statsWindowDays) ? statsWindowDays : undefined,
    })
    return successResponse(result)
  } catch (err) {
    logger.error("GET /api/skills: 查询失败", { error: String(err) })
    return errorResponse("服务器内部错误")
  }
}, "MEMBER")

/** POST /api/skills — 创建自定义技能 */
export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const ip = request.headers.get("x-forwarded-for") || "unknown"
  if (!rateLimit(ip, 10, 60_000)) return Response.json({ error: "请求过于频繁" }, { status: 429 })
  const parsed = validateBody(await request.json().catch(() => null), SkillCreateSchema)
  if (parsed instanceof Response) return parsed

  // 校验 skillMdContent (P1)
  let skillMdWarnings: string[] = []
  if (parsed.skillMdContent) {
    const { validateSkillMd, parseFrontmatter } = await import("@orrix/agent-os/sdk")
    const validation = validateSkillMd(parsed.skillMdContent)
    if (!validation.valid) {
      return errorResponse(`SKILL.md 校验失败: ${validation.errors.join("; ")}`, 400)
    }
    skillMdWarnings = validation.warnings ?? []
    const fm = parseFrontmatter(parsed.skillMdContent)
    if (fm && fm.name && fm.name !== parsed.name) {
      return errorResponse(`前言中的 name "${fm.name}" 与技能名称 "${parsed.name}" 不匹配`, 400)
    }
  }

  const actor = await actorFromSession()
  const auditEntry = await createAuditEntry({
    actor, action: "skill.create", targetType: "skill", targetId: "pending",
    detail: `创建技能: ${parsed.name}${skillMdWarnings.length > 0 ? `; SKILL.md warnings: ${skillMdWarnings.join("; ")}` : ""}`,
    riskLevel: skillMdWarnings.length > 0 ? "medium" : "low",
    workspaceId: ctx.workspaceId,
    automationLevel: (parsed.automationLevel ?? "L2") as "L1" | "L2" | "L3" | "L4",
    triggeredBy: "user",
    contextSnapshot: skillMdWarnings.length > 0 ? { skillMdWarnings } : undefined,
  })
  try {
    const skill = await createSkillRecord({
      workspaceId: ctx.workspaceId,
      name: parsed.name,
      description: parsed.description,
      version: parsed.version,
      category: parsed.category,
      source: parsed.source,
      inputSchema: parsed.inputSchema,
      outputSchema: parsed.outputSchema,
      scenarios: parsed.scenarios,
      automationLevel: parsed.automationLevel,
      skillMdContent: parsed.skillMdContent,
    })

    // 持久化物理 SKILL.md 文件(2026-07-26):
    //   前端传入 skillMdContent 时同步创建 .agents/skills/<name>/SKILL.md
    //   确保文件树与 DB 记录一致,GET /api/skills/[id]/file-content 可读到真实文件
    if (parsed.skillMdContent) {
      persistSkillMdFile(parsed.name, parsed.skillMdContent)
    }

    await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail: `创建成功，目标 ID: ${skill.id}` })

    await writeAuditLog({
      actor,
      action: "skill.created",
      targetType: "skill",
      targetId: skill.id,
      detail: `创建技能: ${skill.name}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[skills/route] skill.created 审计写入失败", { error: err instanceof Error ? err.message : String(err) });
    });

    const responsePayload: Record<string, unknown> = { skill: serializeSkill(skill as unknown as Record<string, unknown>) }
    if (skillMdWarnings.length > 0) responsePayload.warnings = skillMdWarnings
    return successResponse(responsePayload, 201)
  } catch (err) {
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed" })
    return errorResponse("创建技能失败")
  }
}, "MEMBER")
