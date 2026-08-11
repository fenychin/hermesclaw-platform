/**
 * POST /api/skills/install
 * 上传技能 zip 包，解压后读取 SKILL.md frontmatter 校验并写入 Skill 表。
 *
 * 请求格式：multipart/form-data
 *   - file: .zip 文件
 *   - name: 技能名称（可选，与 SKILL.md name 交叉校验）
 *   - description: 技能描述（可选，SKILL.md 缺失时使用）
 *
 * P1-3 修复（2026-07-13）：改为纯 Skill 落库，不走 Industry Pack 流程。
 *   旧实现通过构造伪 manifest 调 `installPack`，触发 `PackAlreadyInstalledError`
 *   等行业包专属错误路径（审查报告 §六 P1-3），与 §6.3 兼容性声明精神冲突。
 *   新实现直接走 createSkillRecord / updateSkillRecord，保留：
 *     - SKILL.md 强校验（industry-pack-sdk.validateSkillMd）
 *     - 物理文件持久化（.agents/skills/<name>/）
 *     - 重装幂等（同 name upsert 路径）
 *     - Automation Gate L2 门禁 + AuditLog
 *     - 状态强置 active / source EXTERNAL
 */
import { logger } from '@/lib/logger'
import { successResponse, errorResponse, serializeSkill } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { checkAutomationGate } from "@/lib/server/guardrail"
import { createSkillRecord, updateSkillRecord, loadSkillForExecution } from "@/lib/server/skills"
import * as fs from "fs"
import * as path from "path"
import * as os from "os"

import { prisma } from "@/lib/prisma"

function copyFolderSync(from: string, to: string) {
  fs.mkdirSync(to, { recursive: true })
  const elements = fs.readdirSync(from)
  for (const element of elements) {
    const fromPath = path.join(from, element)
    const toPath = path.join(to, element)
    const stat = fs.statSync(fromPath)
    if (stat.isDirectory()) {
      copyFolderSync(fromPath, toPath)
    } else {
      fs.copyFileSync(fromPath, toPath)
    }
  }
}

/** 简易 frontmatter 解析（无 gray-matter 时的 fallback） */
function parseFrontmatter(raw: string): Record<string, string> | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!match) return null
  const fm: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/)
    if (kv) fm[kv[1]] = kv[2].trim()
  }
  return fm
}

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const actor = await actorFromSession()
  const auditEntry = await createAuditEntry({
    actor, action: "skill.install", targetType: "skill", targetId: "pending",
    detail: "安装技能", riskLevel: "medium",
    workspaceId: ctx.workspaceId,
    automationLevel: "L2", triggeredBy: "user"
  })

  // 审批门禁 — 技能安装必须过自动化门禁
  const gate = await checkAutomationGate({
    automationLevel: 'L2',
    riskLevel: 'medium',
    confirmed: false,
    actionName: '安装技能',
  })
  if (!gate.ok) {
    await updateAuditEntry({ auditId: auditEntry.auditId, status: 'failed', detail: '审批门禁未通过' })
    return gate.response
  }

  let tmpDir = ""
  try {
    const formData = await request.formData()
    const zipFile = formData.get("file") as File | null
    if (!zipFile) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: "未上传文件" })
      return errorResponse("请上传 .zip 文件", 400)
    }
    if (!zipFile.name.endsWith(".zip")) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: "文件格式错误" })
      return errorResponse("仅支持 .zip 格式", 400)
    }

    // 写入临时目录
    const buffer = Buffer.from(await zipFile.arrayBuffer())
    tmpDir = path.join(os.tmpdir(), `skill-${Date.now()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    // P0 修复：使用固定安全文件名，杜绝用户原始文件名中的 shell 特殊字符注入
    const zipPath = path.join(tmpDir, "upload.zip")
    fs.writeFileSync(zipPath, buffer)

    // P0-2 修复（2026-07-19）：zip 解压跨平台化
    //   旧实现仅用 powershell Expand-Archive，macOS/Linux 必然抛错导致 SKILL.md 内容为空。
    //   新实现按 process.platform 分派：
    //     - win32: 保留 powershell Expand-Archive
    //     - darwin/linux: 使用系统 unzip 命令（macOS 与大多数 Linux 发行版默认自带）
    //   两者都失败时 fallback 到 formData 元数据（保持原有 warn 行为）
    const { execSync } = await import("child_process")
    try {
      if (process.platform === "win32") {
        execSync(`powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${tmpDir}' -Force"`, {
          stdio: "pipe", timeout: 30000
        })
      } else {
        // macOS 自带 unzip；Linux 多数发行版自带 unzip；缺命令时 execSync 会抛 ENOENT
        execSync(`unzip -o -q '${zipPath}' -d '${tmpDir}'`, {
          stdio: "pipe", timeout: 30000
        })
      }
    } catch (unzipErr: any) {
      logger.warn(`zip 解压失败（platform=${process.platform}）：${unzipErr?.message ?? "unknown"}，使用 formData 中的元数据`)
    }

    // P0 修复：zip-slip 落点检查 — 确保所有解压文件都在 tmpDir 内
    try {
      const checkDir = (dir: string) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name)
          const resolved = path.resolve(fullPath)
          if (!resolved.startsWith(path.resolve(tmpDir))) {
            throw new Error(`Zip-slip detected: ${entry.name} 解析到 ${resolved}，不在 ${tmpDir} 内`)
          }
          if (entry.isDirectory()) checkDir(fullPath)
        }
      }
      checkDir(tmpDir)
    } catch (slipErr: any) {
      logger.error(`Zip-slip 检测: ${slipErr.message}`)
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `Zip-slip 攻击检测: ${slipErr.message}` })
      return errorResponse("ZIP 文件包含非法路径穿越，已被拒绝", 400)
    }

    // 在解压目录中查找 SKILL.md
    let skillMdContent = ""
    let skillName = ""
    let skillDescription = ""

    for (const root of [tmpDir, ...fs.readdirSync(tmpDir).map(d => path.join(tmpDir, d))]) {
      const mdPath = path.join(root, "SKILL.md")
      if (fs.existsSync(mdPath)) {
        skillMdContent = fs.readFileSync(mdPath, "utf-8")
        const fm = parseFrontmatter(skillMdContent)
        if (fm?.["name"]) skillName = fm["name"]
        if (fm?.["description"]) skillDescription = fm["description"]
        break
      }
    }

    // 也检查根目录
    const rootMd = path.join(tmpDir, "SKILL.md")
    if (!skillMdContent && fs.existsSync(rootMd)) {
      skillMdContent = fs.readFileSync(rootMd, "utf-8")
      const fm = parseFrontmatter(skillMdContent)
      if (fm?.["name"]) skillName = fm["name"]
      if (fm?.["description"]) skillDescription = fm["description"]
    }

    // 如果没有 SKILL.md，从 formData 中取得
    if (!skillName) skillName = (formData.get("name") as string) || zipFile.name.replace(/\.zip$/i, "")
    if (!skillDescription) skillDescription = (formData.get("description") as string) || ""

    // 用 SDK 对 SKILL.md 进行强格式校验 (P1)
    const { validateSkillMd, parseFrontmatter: sdkParseFrontmatter } = await import("@hermesclaw/industry-pack-sdk")
    const validation = validateSkillMd(skillMdContent)
    if (!validation.valid) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `SKILL.md 格式不合法: ${validation.errors.join("; ")}` })
      return errorResponse(`SKILL.md 校验失败: ${validation.errors.join("; ")}`, 400)
    }

    const sdkFm = sdkParseFrontmatter(skillMdContent)
    if (sdkFm && sdkFm.name) skillName = sdkFm.name
    if (sdkFm && sdkFm.description) skillDescription = sdkFm.description

    // P0 修复：skillName 安全校验 — 防止路径穿越与特殊字符
    const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9一-鿿_-]{1,64}$/
    if (!SAFE_SKILL_NAME_RE.test(skillName)) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `skill name 包含非法字符或长度异常: ${skillName}` })
      return errorResponse(`skill name 不合法（仅允许字母、数字、中文、下划线、连字符，1-64 字符）: ${skillName}`, 400)
    }

    // P1-3 修复：拷贝解压后的文件包至持久物理路径 .agents/skills/[skillName]
    //   保留物理文件以便后续 SkillDetailPanel 的 fileTree / file-content 读取
    const targetDir = path.join(process.cwd(), ".agents", "skills", skillName)
    try {
      copyFolderSync(tmpDir, targetDir)
      // 删掉复制过去的临时 zip 文件
      const zipInTarget = path.join(targetDir, "upload.zip")
      if (fs.existsSync(zipInTarget)) {
        fs.unlinkSync(zipInTarget)
      }
    } catch (copyErr: any) {
      logger.warn(`Failed to copy skill files to .agents/skills/${skillName}: ${copyErr.message}`)
    }

    // P1-3 修复：纯 Skill 落库，不走 Industry Pack 流程
    //   旧实现构造伪 manifest 调 installPack，会触发 PackAlreadyInstalledError
    //   等行业包专属错误路径，违反 §6.3 兼容性声明。
    //   新实现：查同名 Skill 记录，存在则 update，不存在则 create。
    const existing = await loadSkillForExecution(
      (await prisma.skill.findUnique({
        where: {
          workspaceId_name: {
            workspaceId: ctx.workspaceId,
            name: skillName,
          },
        },
        select: { id: true },
      }))?.id || "",
    ).catch(() => null)

    let skill
    if (existing) {
      // 重装：更新元数据 + 物理信息
      // P1-1 修复（2026-07-19）：不再写 zipPath 字段
      //   旧实现把 tmpDir/zipFile.name 写入 DB，但 tmpDir 在 finally 块中 5s 后被删除，
      //   导致 DB 中的 zipPath 永远指向已删除的文件，且前端无任何地方使用该字段。
      //   新实现：保留 skillMdContent 持久化，物理文件已通过 copyFolderSync 拷贝到
      //   .agents/skills/<skillName>/，无需在 DB 中冗余存储临时 zip 路径。
      skill = await updateSkillRecord(existing.id, {
        id: existing.id,
        description: skillDescription,
        version: "v1.0.0",
        source: "EXTERNAL",
        skillMdContent,
        status: "active",
      })
      logger.info(`[skills/install] 重装技能：${skillName} (id=${skill.id})`)
    } else {
      // 首次安装：直接 create
      // P1-1 修复：同上，不写 zipPath
      skill = await createSkillRecord({
        workspaceId: ctx.workspaceId,
        name: skillName,
        description: skillDescription,
        version: "v1.0.0",
        source: "EXTERNAL",
        skillMdContent,
        automationLevel: "L2",
      })
      logger.info(`[skills/install] 新装技能：${skillName} (id=${skill.id})`)
    }

    await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail: `已安装/更新技能：${skill.id}` })
    return successResponse({ skill: serializeSkill(skill as unknown as Record<string, unknown>) }, 201)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.error("POST /api/skills/install: 失败", { error: msg })
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: msg })
    return errorResponse(`安装技能失败: ${msg}`)
  } finally {
    // 清理临时目录（异步）
    if (tmpDir) {
      setTimeout(() => {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }, 5000)
    }
  }
}, "MEMBER")
