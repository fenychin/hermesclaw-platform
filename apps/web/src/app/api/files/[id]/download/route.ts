/**
 * GET /api/files/[id]/download — 文件下载
 * 流式读取磁盘文件并返回给浏览器，设置 Content-Disposition: attachment
 *
 * L-2 修复：路径穿越防御
 *   record.url 来自数据库，理论上由 upload 路由写入受控值。但防御性编程要求
 *   不信任任何持久化数据（可能被 SQL 注入、后台直接改库、历史脏数据污染）。
 *   修复：解析后校验 diskPath 必须位于 public/uploads/ 目录内。
 */
import { prisma } from "@/lib/prisma"
import { errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext , UnauthorizedError } from "@/lib/workspace"
import { logger } from "@/lib/logger"
import { createReadStream, existsSync } from "fs"
import { basename, resolve, relative } from "path"
import { Readable } from "stream"

export const runtime = "nodejs"

/** 允许的文件存储根目录（绝对路径） */
const UPLOADS_ROOT = resolve(process.cwd(), "public", "uploads")

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await buildWorkspaceContext(request)
    const { id } = await params

    const record = await prisma.fileRecord.findFirst({
      where: { id, workspaceId: ctx.workspaceId, deletedAt: null },
    })
    if (!record) return errorResponse("文件不存在", 404)

    // L-2 修复：路径穿越防御
    // 1. record.url 必须以 /uploads/ 开头（upload 路由的固定写入前缀）
    // 2. 解析后绝对路径必须位于 UPLOADS_ROOT 目录内（防 ../ 穿越）
    if (!record.url.startsWith("/uploads/")) {
      logger.warn("[files/download] record.url 不在允许的 /uploads/ 前缀下", {
        fileId: id,
        urlPrefix: record.url.slice(0, 20),
      })
      return errorResponse("文件路径非法", 400)
    }
    const diskPath = resolve(process.cwd(), "public", record.url)
    const relativePath = relative(UPLOADS_ROOT, diskPath)
    // relative() 返回以 ../ 开头表示路径在 UPLOADS_ROOT 之外
    if (relativePath.startsWith("..") || relativePath === "") {
      logger.warn("[files/download] 路径穿越检测：diskPath 不在 UPLOADS_ROOT 内", {
        fileId: id,
        diskPath,
      })
      return errorResponse("文件路径非法", 400)
    }
    if (!existsSync(diskPath)) {
      return errorResponse("文件已从磁盘删除，无法下载", 404)
    }

    // 推断 Content-Type
    const mimeType = record.mimeType || "application/octet-stream"
    const safeFileName = encodeURIComponent(basename(record.name))

    // 使用 Node.js ReadStream → Web ReadableStream
    const nodeStream = createReadStream(diskPath)
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>

    return new Response(webStream, {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `attachment; filename*=UTF-8''${safeFileName}`,
        "Content-Length": String(record.size),
        "Cache-Control": "private, no-cache",
      },
    })
  } catch (err) {
    if (err instanceof UnauthorizedError) return errorResponse("未登录或会话已过期", 401)
    logger.error("GET /api/files/[id]/download: 失败", { error: err instanceof Error ? err.message : "未知" })
    return errorResponse("下载失败")
  }
}
