/**
 * File Upload Service — 文件上传业务逻辑
 * v2: 上传后写 FileRecord DB，文本提取完成后更新 parseStatus
 */
import { writeFile, mkdir } from "fs/promises"
import { join } from "path"
import { prisma } from "@/lib/prisma"
import { actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { writeAgentLog } from "@/lib/server/agent-log"
import { extractFileText } from "@/lib/server/extract-file-text"
import { isRecognizableImage, recognizeUploadedImage } from "@/lib/server/vision-recognition-service"
import { ingestFileRecordToKnowledge } from "@/lib/server/knowledge/file-bridge"
import { logger } from "@/lib/logger"

// S-R4 修复（2026-08-29）：剔除 .svg / .html / .htm 白名单。
// 这些文件写入 public/uploads/ 后可被浏览器直接导航渲染，构成存储型 XSS
// （nosniff 对正确的 Content-Type 无效，X-Frame-Options 不防直接导航）。
// 如后续产品需要 svg/html 上传，必须走受控下载通道（Content-Disposition: attachment）。
const ALLOWED_MIME_TYPES = new Set(["application/pdf","application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.ms-excel","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/vnd.ms-powerpoint","application/vnd.openxmlformats-officedocument.presentationml.presentation","text/plain","text/csv","text/markdown","application/json","text/xml","image/png","image/jpeg","image/gif","image/webp","video/mp4","video/quicktime","video/x-msvideo","video/webm","audio/mpeg","audio/mp4","audio/wav","audio/ogg","audio/x-m4a","application/zip","application/x-rar-compressed","application/gzip"])
const ALLOWED_EXTENSIONS = new Set([".pdf",".doc",".docx",".xls",".xlsx",".ppt",".pptx",".txt",".csv",".md",".json",".xml",".png",".jpg",".jpeg",".gif",".webp",".mp4",".mov",".avi",".webm",".mp3",".m4a",".wav",".ogg",".zip",".rar",".gz"])
const MAX_FILE_SIZE = 50 * 1024 * 1024

/** 根据扩展名推断业务分类 */
function inferCategory(ext: string): string {
  const e = ext.replace(".", "").toLowerCase()
  if (["png","jpg","jpeg","gif","webp"].includes(e)) return "image"
  if (["mp4","mov","avi","webm"].includes(e)) return "video"
  if (["mp3","m4a","wav","ogg"].includes(e)) return "audio"
  if (["zip","rar","gz","7z"].includes(e)) return "archive"
  return "archive"
}

export class FileUploadError extends Error {
  constructor(public readonly httpStatus: number, message: string) { super(message); this.name = "FileUploadError" }
}

export async function uploadFile(
  file: File,
  workspaceId: string,
  elapsed: () => string,
  options?: { autoParse?: boolean; projectId?: string }
) {
  if (file.size > MAX_FILE_SIZE) throw new FileUploadError(400, "文件大小超过限制（最大 50MB）")
  if (file.size === 0) throw new FileUploadError(400, "文件为空")
  const ext = file.name.toLowerCase().slice(file.name.lastIndexOf("."))
  if (!ALLOWED_EXTENSIONS.has(ext)) throw new FileUploadError(400, `不支持的文件类型: ${ext}`)
  if (file.type && !ALLOWED_MIME_TYPES.has(file.type)) throw new FileUploadError(400, `不支持的 MIME 类型: ${file.type}`)

  const fileId = crypto.randomUUID()
  const safeName = file.name.replace(/[^a-zA-Z0-9._\-一-鿿]/g, "_")
  const uniqueName = `${Date.now()}-${fileId.slice(0, 8)}-${safeName}`
  const sizeMB = (file.size / (1024 * 1024)).toFixed(2)
  const url = `/uploads/${workspaceId}/${uniqueName}`
  const category = inferCategory(ext)
  const actor = await actorFromSession()
  const autoParse = options?.autoParse !== false // 默认 true

  // 两阶段审计预记录
  const auditEntry = await createAuditEntry({
    actor,
    action: "file.upload",
    targetType: "file",
    targetId: fileId,
    riskLevel: "low",
    automationLevel: "L2",
    triggeredBy: "user",
    workspaceId,
    detail: `${file.name} (${sizeMB}MB)`,
    contextSnapshot: { fileName: file.name, size: file.size, type: file.type || "unknown" }
  })

  try {
    // 写磁盘
    const uploadsDir = join(process.cwd(), "public", "uploads", workspaceId)
    await mkdir(uploadsDir, { recursive: true })
    const buffer = Buffer.from(await file.arrayBuffer())
    await writeFile(join(uploadsDir, uniqueName), buffer)

    // 写 DB —— 初始 parseStatus=parsing（若自动解析）或 unparsed
    const fileRecord = await prisma.fileRecord.create({
      data: {
        id: fileId,
        workspaceId,
        name: file.name,
        type: ext.replace(".", ""),
        mimeType: file.type || "application/octet-stream",
        category,
        size: file.size,
        url,
        parseStatus: autoParse ? "parsing" : "unparsed",
        vectorIndexStatus: "unindexed",
        tags: "[]",
        relatedProjectId: options?.projectId || null,
        versions: JSON.stringify([
          { id: `ver-${fileId.slice(0, 8)}-1`, fileName: file.name, size: file.size, operator: actor, createdAt: new Date().toISOString() }
        ]),
        operatedBy: actor,
      }
    })

    await updateAuditEntry({ auditId: auditEntry.auditId, status: "success", detail: `文件已上传: ${url}` })
    void writeAgentLog({ workspaceId, source: "hermes-chat", taskName: "文件上传", status: "success", duration: elapsed(), detail: `${file.name} (${sizeMB}MB)`, riskLevel: "low" })

    // 同步文本提取（等待完成后再返回，确保前端 reload 时 parseContent 已填充）
    let extractedResult: { ok: boolean; content?: string; note?: string } | undefined
    let finalParseStatus = fileRecord.parseStatus

    if (autoParse) {
      // ── 图片分支：走图像识别插件层（OCR 主路 + Vision 兜底）──
      // 图片不进入 extractFileText（其纯文本 fallback 会把二进制解码成乱码污染上下文）
      if (category === "image" && isRecognizableImage(file.type)) {
        const visionResult = await recognizeUploadedImage({
          buffer,
          mimeType: file.type,
          fileName: file.name,
          workspaceId,
          fileId,
        })
        if (visionResult.ok && visionResult.content) {
          extractedResult = { ok: true, content: visionResult.content }
          finalParseStatus = "parsed"
        } else {
          extractedResult = { ok: false, note: visionResult.note ?? "图像识别未产出内容" }
          finalParseStatus = "failed"
        }
        await prisma.fileRecord.update({
          where: { id: fileId },
          data: {
            parseStatus: finalParseStatus,
            parseSummary: extractedResult.ok
              ? (extractedResult.content ?? "").slice(0, 500)
              : extractedResult.note,
            parseContent: extractedResult.ok ? extractedResult.content : null,
          },
        })
      } else {
      try {
        const extractResult = await extractFileText(buffer, file.type, file.name)
        logger.info("extractFileText 结果", { fileId, fileName: file.name, mimeType: file.type, ok: extractResult.ok, note: extractResult.note, contentLen: extractResult.content?.length })
        extractedResult = {
          ok: extractResult.ok,
          content: extractResult.content,
          note: extractResult.note,
        }
        finalParseStatus = extractResult.ok ? "parsed" : "failed"
        await prisma.fileRecord.update({
          where: { id: fileId },
          data: {
            parseStatus: finalParseStatus,
            parseSummary: extractResult.ok ? extractResult.content?.slice(0, 500) : extractResult.note,
            parseContent: extractResult.ok ? extractResult.content : null,
          },
        })
      } catch (extractErr) {
        logger.error("文本提取异常", { fileId, error: extractErr instanceof Error ? extractErr.message : "未知" })
        finalParseStatus = "failed"
        extractedResult = { ok: false, note: "文本提取异常" }
        await prisma.fileRecord.update({ where: { id: fileId }, data: { parseStatus: "failed", parseSummary: "文本提取异常" } }).catch(() => {})
      }
      }
    }

    // P1 知识库自动入库：解析成功的文件异步 ingest 为知识资产（媒体类由桥接器内部过滤）。
    // fire-and-forget：状态机经 FileRecord.vectorIndexStatus 回写，不阻塞上传响应。
    if (finalParseStatus === "parsed" && extractedResult?.ok && extractedResult.content) {
      void ingestFileRecordToKnowledge({
        workspaceId,
        fileId,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        fileCategory: category,
        parseContent: extractedResult.content,
        operatedBy: actor,
      })
    }

    return {
      id: fileRecord.id,
      name: file.name,
      url,
      size: file.size,
      type: file.type || "application/octet-stream",
      category,
      parseStatus: finalParseStatus,
      extracted: extractedResult,
    }
  } catch (writeError) {
    await updateAuditEntry({ auditId: auditEntry.auditId, status: "failed", detail: `写入失败: ${writeError instanceof Error ? writeError.message : "未知错误"}` })
    throw writeError
  }
}
