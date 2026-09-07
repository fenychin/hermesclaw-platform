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

/** 简易 frontmatter 解析（无 gray-matter时的 fallback） */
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

// P1 安全修复（2026-09-03）：zip 条目必须在解压【前】校验。
//   原实现先 `unzip -o` 解压、后做落点检查——穿越/符号链接条目在检测前就已落盘。
//   现在直接从 buffer 解析 ZIP local file header（PK\x03\x04）与 central directory
//   （PK\x01\x02），拒绝：绝对路径、含 .. 的相对路径、符号链接条目、加密条目、
//   条目数超限、解压后总体积超限。检测先行 + 解压后落点复查（defense in depth）。
const MAX_ZIP_BYTES = 50 * 1024 * 1024
const MAX_ZIP_ENTRIES = 10_000
const MAX_ZIP_UNCOMPRESSED = 500 * 1024 * 1024

function validateZipEntries(buffer: Buffer): { ok: boolean; reason?: string } {
  let entryCount = 0
  let totalUncompressed = 0
  for (let i = 0; i + 4 <= buffer.length; i++) {
    if (buffer[i] !== 0x50 || buffer[i + 1] !== 0x4b) continue
    const sig = buffer.readUInt32LE(i)
    const isCentral = sig === 0x02014b50
    if (!isCentral && sig !== 0x04034b50) continue
    const nameLen = buffer.readUInt16LE(i + (isCentral ? 28 : 26))
    const extraLen = buffer.readUInt16LE(i + (isCentral ? 30 : 28))
    const commentLen = isCentral ? buffer.readUInt16LE(i + 32) : 0
    const nameOff = i + (isCentral ? 46 : 30)
    if (nameOff + nameLen > buffer.length) return { ok: false, reason: "ZIP 结构损坏（文件名越界）" }
    const name = buffer.toString("utf8", nameOff, nameOff + nameLen)
    const normalized = name.replace(/\\/g, "/")
    if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
      return { ok: false, reason: `非法绝对路径条目: ${name}` }
    }
    if (normalized.split("/").includes("..")) {
      return { ok: false, reason: `路径穿越条目: ${name}` }
    }
    if (isCentral) {
      entryCount++
      if (entryCount > MAX_ZIP_ENTRIES) {
        return { ok: false, reason: `ZIP 条目数超过上限 ${MAX_ZIP_ENTRIES}` }
      }
      const uncompressedSize = buffer.readUInt32LE(i + 24)
      totalUncompressed += uncompressedSize
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED) {
        return { ok: false, reason: `ZIP 解压后总体积超过上限 ${Math.floor(MAX_ZIP_UNCOMPRESSED / 1024 / 1024)}MB` }
      }
      const externalAttrs = buffer.readUInt32LE(i + 38)
      const mode = (externalAttrs >>> 16) & 0o170000
      if (mode === 0o120000) {
        return { ok: false, reason: `符号链接条目: ${name}` }
      }
      const flags = buffer.readUInt16LE(i + 8)
      if (flags & 0x1) {
        return { ok: false, reason: `加密条目不支持: ${name}` }
      }
    }
    // 跳过本条目剩余字段，减少无效扫描
    i = nameOff + nameLen + extraLen + commentLen - 1
  }
  return { ok: true }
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
    // P1 安全修复（2026-09-03）：解压前完成大小上限 + 条目校验（穿越/符号链接/加密/炸弹）
    if (zipFile.size > MAX_ZIP_BYTES) {
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `ZIP 超过大小上限 ${Math.floor(MAX_ZIP_BYTES / 1024 / 1024)}MB` })
      return errorResponse(`ZIP 文件过大（上限 ${Math.floor(MAX_ZIP_BYTES / 1024 / 1024)}MB）`, 400)
    }
    const buffer = Buffer.from(await zipFile.arrayBuffer())
    const zipValidation = validateZipEntries(buffer)
    if (!zipValidation.ok) {
      logger.warn(`[skills/install] ZIP 条目校验失败: ${zipValidation.reason}`)
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `ZIP 条目校验失败: ${zipValidation.reason}` })
      return errorResponse(`ZIP 文件包含非法条目，已被拒绝（${zipValidation.reason}）`, 400)
    }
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
    // P0 修复（2026-08-22）：catch 块原本只 logger.warn 静默吞错，导致 unzip 缺失时 zip 实际未解压
    //   但流程继续走完，最终以"SKILL.md 内容为空"误导用户。现改为捕获后记录 unzip 失败状态
    //   并在 SKILL.md 搜索阶段暴露根因（unzipErr.message），便于运维定位（Docker slim 镜像缺 unzip 等）。
    const { execSync } = await import("child_process")
    let unzipErrMessage: string | null = null
    try {
      if (process.platform === "win32") {
        execSync(`powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${tmpDir}' -Force"`, {
          stdio: "pipe", timeout: 30000
        })
      } else {
        // macOS 自带 unzip；Linux Debian slim 镜像需 apt install unzip（见 docker/Dockerfile）
        execSync(`unzip -o -q '${zipPath}' -d '${tmpDir}'`, {
          stdio: "pipe", timeout: 30000
        })
      }
    } catch (unzipErr) {
      // P0 修复：把 ENOENT 等根因保存到 unzipErrMessage，让下游 SKILL.md 搜索能精确归因
      // 旧实现只 logger.warn，导致 zip 实际未解压但用户收到"SKILL.md 内容为空"误导信息
      // execSync 失败时抛 Error 且携带 code（ENOENT 等），此处显式收窄到 Error & { code }
      const execError =
        unzipErr instanceof Error ? (unzipErr as Error & { code?: string | number }) : null
      const unzipCode = execError?.code != null ? String(execError.code) : undefined
      const unzipMessage = execError?.message ?? "unknown"
      unzipErrMessage = unzipCode
        ? `解压失败 (${unzipCode}): ${unzipMessage}`
        : `解压失败: ${unzipMessage}`
      logger.warn(`[skills/install] zip 解压失败（platform=${process.platform}）：${unzipErrMessage}`)
    }

    // P0 修复：zip-slip 落点检查 — 确保所有解压文件都在 tmpDir 内
    // P1 补充（2026-09-03）：lstat 拒绝符号链接条目（防止解压期创建的链接把
    // copyFolderSync 引向宿主任意文件）
    try {
      const checkDir = (dir: string) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name)
          const resolved = path.resolve(fullPath)
          if (!resolved.startsWith(path.resolve(tmpDir))) {
            throw new Error(`Zip-slip detected: ${entry.name} 解析到 ${resolved}，不在 ${tmpDir} 内`)
          }
          if (entry.isSymbolicLink()) {
            throw new Error(`Symbolic link entry detected: ${entry.name}`)
          }
          if (entry.isDirectory()) checkDir(fullPath)
        }
      }
      checkDir(tmpDir)
    } catch (slipErr) {
      const slipMessage = slipErr instanceof Error ? slipErr.message : String(slipErr)
      logger.error(`Zip-slip 检测: ${slipMessage}`)
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `Zip-slip 攻击检测: ${slipMessage}` })
      return errorResponse("ZIP 文件包含非法路径穿越，已被拒绝", 400)
    }

    // 在解压目录中查找 SKILL.md
    // P0 修复（2026-08-22）：改为递归搜索
    //   旧实现只检查 tmpDir 根 + 一级子目录，遇到 GitHub 仓库 zip
    //   （目录名 ≠ skill 名，如 op7418-guizang-ppt-skill-main/ 嵌套 skill-name/）
    //   或 zipped skill-name/skill-name/SKILL.md 双层嵌套结构会找不到。
    //   新实现：递归遍历 tmpDir 全部子目录，深度优先找第一个 SKILL.md。
    let skillMdContent = ""
    let skillName = ""
    let skillDescription = ""
    let skillMdRelPath = ""

    /**
     * 递归查找 SKILL.md（深度优先，返回第一个）
     * 排除 __MACOSX、.DS_Store、.git 等系统/版本控制目录（这些是 macOS/git 副产品）
     */
    const findSkillMd = (dir: string): string | null => {
      const SKIP_DIRS = new Set(["__MACOSX", ".git", "node_modules", ".vscode", ".idea"])
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return null
      }
      // 优先返回本目录的 SKILL.md（深度优先：根目录优先于子目录）
      const directMd = path.join(dir, "SKILL.md")
      if (fs.existsSync(directMd)) return directMd
      // 递归子目录
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (SKIP_DIRS.has(entry.name)) continue
        const found = findSkillMd(path.join(dir, entry.name))
        if (found) return found
      }
      return null
    }

    const skillMdPath = findSkillMd(tmpDir)
    if (skillMdPath) {
      skillMdRelPath = path.relative(tmpDir, skillMdPath)
      skillMdContent = fs.readFileSync(skillMdPath, "utf-8")
      const fm = parseFrontmatter(skillMdContent)
      if (fm?.["name"]) skillName = fm["name"]
      if (fm?.["description"]) skillDescription = fm["description"]
    }

    // 如果没有 SKILL.md，从 formData 中取得
    if (!skillName) skillName = (formData.get("name") as string) || zipFile.name.replace(/\.zip$/i, "")
    if (!skillDescription) skillDescription = (formData.get("description") as string) || ""

    // 用 SDK 对 SKILL.md 进行强格式校验 (P1)
    const { validateSkillMd, parseFrontmatter: sdkParseFrontmatter } = await import("@orrix/agent-os/sdk")
    const validation = validateSkillMd(skillMdContent)
    if (!validation.valid) {
      // P0 修复（2026-08-22）：校验失败时区分"内容确实为空"与"解压失败"两种根因
      //   旧实现统一报"SKILL.md 内容为空"，掩盖 unzip 缺失等运维类问题。
      //   新实现：若 unzip 失败 + 找不到 SKILL.md → 报"ZIP 解压失败，无法读取 SKILL.md"
      //   若解压成功但 SKILL.md 自身内容空/格式错 → 报 validator 真实错误
      //   用户可据此判断是上传文件问题还是服务端环境问题。
      let errMsg: string
      if (unzipErrMessage && !skillMdContent) {
        errMsg = `SKILL.md 校验失败: ZIP 解压失败 (${unzipErrMessage})，请检查服务端是否已安装 unzip 命令或 zip 文件是否完整`
      } else if (!skillMdContent) {
        errMsg = `SKILL.md 校验失败: 在 zip 包中未找到 SKILL.md 文件（${skillMdRelPath ? `扫描路径: ${skillMdRelPath}` : "目录树全部子目录均无 SKILL.md"}）`
      } else {
        errMsg = `SKILL.md 校验失败: ${validation.errors.join("; ")}`
      }
      await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: errMsg })
      return errorResponse(errMsg, 400)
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
    } catch (copyErr) {
      logger.warn(`Failed to copy skill files to .agents/skills/${skillName}: ${copyErr instanceof Error ? copyErr.message : String(copyErr)}`)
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
