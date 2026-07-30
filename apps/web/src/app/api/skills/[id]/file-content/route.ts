import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getSkillById } from "@/lib/server/skills"
import * as fs from "fs"
import * as path from "path"

type RouteParams = { params: Promise<{ id: string }> }

function getSkillDirectory(skillId: string, skillName: string): string | null {
  // P1-2 + P3-2 修复（2026-07-19）：
  //   1. 去除写死的 Windows 路径 `C:\\Users\\frankfeny\\.gemini\\...`（P3-2）
  //      该路径仅在原开发者本机有效，macOS/Linux 上恒为 false，属于死代码
  //   2. 与 [id]/route.ts 的 getSkillDirectory 策略对齐（P1-2）
  //      优先用 skillName（中文/英文皆可），再用 commandName（剥离 skill- 前缀）
  //   3. 未来如需支持自定义 skills 目录，应通过环境变量 SKILLS_ROOT 注入
  const commandName = skillId.startsWith("skill-") ? skillId.substring(6) : skillId
  const candidates = [
    path.join(process.cwd(), ".agents", "skills", skillName),
    path.join(process.cwd(), "..", ".agents", "skills", skillName),
    path.join(process.cwd(), ".agents", "skills", commandName),
    path.join(process.cwd(), "..", ".agents", "skills", commandName),
    path.join(process.cwd(), ".claude", "skills", commandName),
    path.join(process.cwd(), "..", ".claude", "skills", commandName),
  ]
  // 可选环境变量注入（向后兼容：未设置则跳过）
  const skillsRoot = process.env.SKILLS_ROOT
  if (skillsRoot) {
    candidates.push(path.join(skillsRoot, skillName))
    candidates.push(path.join(skillsRoot, commandName))
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate
    }
  }
  return null
}

/** GET /api/skills/[id]/file-content?path=SKILL.md — 获取技能下具体文件内容 */
export const GET = withRBAC<RouteParams>(async (request: Request, ctx: WorkspaceContext, { params }) => {
  const { id } = await params
  const url = new URL(request.url)
  const filePathParam = url.searchParams.get("path")

  if (!filePathParam) {
    return errorResponse("缺少 path 参数", 400)
  }

  const skill = await getSkillById(id)
  if (!skill) return errorResponse("技能不存在", 404)
  if (skill.workspaceId !== ctx.workspaceId) return errorResponse("无权访问该技能", 403)

  // 安全检查：防止路径穿透攻击
  const normPath = path.normalize(filePathParam)
  if (normPath.startsWith("..") || path.isAbsolute(normPath)) {
    return errorResponse("非法的路径参数", 400)
  }

  const skillDir = getSkillDirectory(skill.id, skill.name)
  if (skillDir) {
    const fullPath = path.resolve(skillDir, normPath)
    if (fullPath.startsWith(skillDir) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      try {
        const content = fs.readFileSync(fullPath, "utf-8")
        return successResponse({ content })
      } catch (err) {
        logger.error(`Failed to read file: ${fullPath}`, { error: String(err) })
      }
    }
  }

  // 兜底 1：如果是读取 SKILL.md，但磁盘上不存在，返回数据库里的 skillMdContent
  if (normPath === "SKILL.md" && skill.skillMdContent) {
    return successResponse({ content: skill.skillMdContent })
  }

  // 兜底 2：SKILL.md 既无磁盘文件也无 skillMdContent，基于元数据生成临时内容
  // —— 避免 seed 创建的 skills（无磁盘目录、无 MD content）在前端显示"读取文件失败"
  if (normPath === "SKILL.md") {
    const fmName = skill.name.replace(/\s+/g, "-").toLowerCase()
    const generated = [
      "---",
      `name: ${fmName}`,
      `description: ${skill.description || ""}`,
      `version: ${skill.version || "1.0.0"}`,
      `category: ${skill.category || "general"}`,
      `automationLevel: ${skill.automationLevel || "L2"}`,
      "---",
      "",
      `# ${skill.name}`,
      "",
      skill.description || "（暂无描述）",
      "",
      "## 输入规格",
      "",
      "```json",
      (() => {
        try { return JSON.stringify(JSON.parse(skill.inputSchema || "{}"), null, 2) } catch { return skill.inputSchema || "{}" }
      })(),
      "```",
      "",
      "## 输出规格",
      "",
      "```json",
      (() => {
        try { return JSON.stringify(JSON.parse(skill.outputSchema || "{}"), null, 2) } catch { return skill.outputSchema || "{}" }
      })(),
      "```",
      "",
      "## 适用场景",
      "",
      (() => {
        try {
          const arr = JSON.parse(skill.scenarios || "[]")
          return Array.isArray(arr) && arr.length > 0 ? arr.map((s: string) => `- ${s}`).join("\n") : "- 通用场景"
        } catch { return "- 通用场景" }
      })(),
      "",
    ].join("\n")
    return successResponse({ content: generated })
  }

  return errorResponse("文件不存在", 404)
}, "MEMBER")
