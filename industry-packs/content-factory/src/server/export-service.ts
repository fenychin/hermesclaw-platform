/**
 * ExportPackage 服务（M4 / Prompt 6 · 发布包真产物）
 *
 * - MVP 的"发布"实体：zip 内含真实文件（内容素材原件 + 封面 + 字幕 SRT + 标题/标签/发布说明），
 *   走 media-storage 落盘，bundleUrl 为权限化 API 下载端点（见 /api/growth/export-packages/[id]/download）。
 * - fail-closed：导出前必须存在 decision === 'approved' 的发布审批点（未批准内容不能导出，R4）。
 * - 一次 PublishTask 可多次导出（修订后重新打包），每次导出独立 ExportPackage + 独立审计链；
 *   manifest 为不可变快照（写后禁 update），包内附带 manifest.json 便于离线追溯。
 * - 素材缺失/文件不可读 → 400（导出必须真产物，缺料即失败，不产空包）。
 */
import { getZipArchive, prisma } from "./host"
import { Prisma } from "../../generated/prisma/client"
import { AppException } from "./shared/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { getMediaStorage, type MediaStorage } from "./shared/media-storage"
import { recordContentFactoryAudit } from "./audit"
import { getAsset } from "./asset-service"
import { assertPublishApprovalApproved, getPublishTask } from "./publish-service"

// ==============================
// Manifest 类型
// ==============================

export type ExportManifestFile = {
  /** 包内相对路径（assets/ cover/ subtitles/ metadata/ manifest.json） */
  path: string
  size: number
  /** 来源 Asset id（元数据/字幕文件无来源素材时缺省） */
  sourceAssetId?: string
}

export type ExportManifest = {
  publishTaskId: string
  channel: string
  locale: string
  scriptId: string | null
  generatedAt: string
  files: ExportManifestFile[]
}

// ==============================
// 查询
// ==============================

export async function getExportPackage(workspaceId: string, id: string) {
  const row = await prisma.exportPackage.findFirst({ where: { id, workspaceId } })
  if (!row) {
    throw new AppException("EXPORT_PACKAGE_NOT_FOUND", `ExportPackage 不存在或无权访问：${id}`, 404)
  }
  return row
}

export async function listExportPackages(workspaceId: string, options: { publishTaskId?: string } = {}) {
  const where: Record<string, unknown> = { workspaceId }
  if (options.publishTaskId) where.publishTaskId = options.publishTaskId
  return prisma.exportPackage.findMany({ where, orderBy: { createdAt: "desc" } })
}

// ==============================
// 打包辅助
// ==============================

/** Json 列脏数据防御：仅保留非空字符串项（与 publish-service 同规则） */
function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

/**
 * fileUrl → media-storage key：
 * - local 后端：/uploads/<key> → <key>
 * - OSS 后端：完整 URL 取 pathname（支持 CDN 域名）
 * - 兜底：无法解析时按原始串去前导斜杠处理
 */
export function resolveStorageKey(fileUrl: string): string {
  if (fileUrl.startsWith("/uploads/")) return fileUrl.slice("/uploads/".length)
  try {
    return decodeURIComponent(new URL(fileUrl).pathname).replace(/^\/+/, "")
  } catch {
    return fileUrl.replace(/^\/+/, "")
  }
}

/** zip 内文件名清洗（禁路径分隔符与控制字符，限长保 CJK） */
function sanitizeZipName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\r\n]/g, "_").trim()
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "file"
}

/** 字幕节奏：逐条 3 秒顺序排列（MVP 无分镜时长元数据，统一节奏可读即可） */
const CAPTION_SECONDS = 3

function formatSrtTime(totalSeconds: number): string {
  const ms = Math.floor((totalSeconds % 1) * 1000)
  const s = Math.floor(totalSeconds) % 60
  const m = Math.floor(totalSeconds / 60) % 60
  const h = Math.floor(totalSeconds / 3600)
  const pad = (n: number, width = 2) => String(n).padStart(width, "0")
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`
}

/** VideoScript.captions（JSON string[]）→ SRT 文本；空/脏数据返回 null（不产空字幕文件） */
function buildSrtFromCaptions(captions: unknown): string | null {
  const lines = Array.isArray(captions)
    ? captions.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
  if (lines.length === 0) return null
  return lines
    .map((text, index) => {
      const start = index * CAPTION_SECONDS
      const end = start + CAPTION_SECONDS
      return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text.trim()}\n`
    })
    .join("\n")
}

interface ZipEntry {
  name: string
  content: Buffer
}

/** archiver 内存打包（level 9；entries 全为 Buffer，无外部文件引用） */
async function buildZipBuffer(entries: ZipEntry[]): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 宿主转发 archiver 类
  const ZipArchiveCtor = getZipArchive() as any
  const archive = new ZipArchiveCtor({ zlib: { level: 9 } })
  const chunks: Buffer[] = []
  archive.on("data", (chunk: Buffer) => chunks.push(chunk))
  const finished = new Promise<Buffer>((resolve, reject) => {
    archive.on("end", () => resolve(Buffer.concat(chunks)))
    archive.on("error", reject)
    archive.on("warning", (err: { code?: string }) => {
      if (err.code !== "ENOENT") reject(err)
    })
  })
  for (const entry of entries) {
    archive.append(entry.content, { name: entry.name })
  }
  await archive.finalize()
  return finished
}

/** 读取单个 Asset 真实文件（fileUrl 缺失/读取失败 → 400，不产空包） */
async function readAssetBuffer(
  storage: MediaStorage,
  asset: { id: string; fileName: string; fileUrl: string | null },
): Promise<{ content: Buffer; zipName: string }> {
  if (!asset.fileUrl) {
    throw new AppException("EXPORT_SOURCE_MISSING", `Asset ${asset.id} 缺少 fileUrl，无法打包真产物`, 400)
  }
  try {
    const content = await storage.get(resolveStorageKey(asset.fileUrl))
    return { content, zipName: sanitizeZipName(asset.fileName) }
  } catch (err) {
    throw new AppException(
      "EXPORT_SOURCE_UNREADABLE",
      `Asset ${asset.id} 文件读取失败（${asset.fileUrl}）：${err instanceof Error ? err.message : String(err)}`,
      400,
    )
  }
}

function pushEntry(entries: ZipEntry[], files: ExportManifestFile[], name: string, content: Buffer, sourceAssetId?: string) {
  entries.push({ name, content })
  files.push({ path: name, size: content.byteLength, ...(sourceAssetId ? { sourceAssetId } : {}) })
}

// ==============================
// 导出主流程
// ==============================

/**
 * 创建导出包（真产物 zip）。
 * 门禁链：审批 approved（fail-closed）→ 素材齐备且可读 → zip 打包 → media-storage 落盘 → 落库 + 审计。
 */
export async function createExportPackage(workspaceId: string, publishTaskId: string, actorId: string) {
  const task = await getPublishTask(workspaceId, publishTaskId)
  await assertPublishApprovalApproved(task)

  const storage = getMediaStorage()
  const contentAssetIds = toStringList(task.contentAssetIds)
  const assetIds = [...new Set([...contentAssetIds, ...(task.coverAssetId ? [task.coverAssetId] : [])])]
  if (assetIds.length === 0) {
    throw new AppException("EXPORT_NO_ASSETS", "PublishTask 未引用任何素材，无真产物可导出", 400)
  }

  const entries: ZipEntry[] = []
  const files: ExportManifestFile[] = []

  // 内容素材（视频/图片/字幕 VTT）：assets/01-<fileName>
  for (const [index, assetId] of contentAssetIds.entries()) {
    const asset = await getAsset(workspaceId, assetId)
    const { content, zipName } = await readAssetBuffer(storage, asset)
    pushEntry(entries, files, `assets/${String(index + 1).padStart(2, "0")}-${zipName}`, content, asset.id)
  }

  // 封面：cover/<fileName>
  if (task.coverAssetId) {
    const asset = await getAsset(workspaceId, task.coverAssetId)
    const { content, zipName } = await readAssetBuffer(storage, asset)
    pushEntry(entries, files, `cover/${zipName}`, content, asset.id)
  }

  // 字幕：subtitles/captions.srt（来自 VideoScript.captions；无脚本或空字幕则跳过）
  if (task.scriptId) {
    const script = await prisma.videoScript.findFirst({
      where: { id: task.scriptId, workspaceId },
      select: { captions: true },
    })
    const srt = script ? buildSrtFromCaptions(script.captions) : null
    if (srt) {
      pushEntry(entries, files, "subtitles/captions.srt", Buffer.from(srt, "utf-8"))
    }
  }

  // 元数据三件套：标题 / 标签 / 发布说明（caption 即发布说明）
  pushEntry(entries, files, "metadata/title.txt", Buffer.from(task.title, "utf-8"))
  const hashtags = toStringList(task.hashtags)
  if (hashtags.length > 0) {
    pushEntry(entries, files, "metadata/hashtags.txt", Buffer.from(hashtags.join("\n"), "utf-8"))
  }
  pushEntry(entries, files, "metadata/caption.md", Buffer.from(task.caption, "utf-8"))

  // manifest 不可变快照：库内一份 + 包内一份（离线可追溯）
  const manifest: ExportManifest = {
    publishTaskId: task.id,
    channel: task.channel,
    locale: task.locale,
    scriptId: task.scriptId ?? null,
    generatedAt: new Date().toISOString(),
    files,
  }
  pushEntry(entries, files, "manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf-8"))

  // 打包 + 落盘
  const zipBuffer = await buildZipBuffer(entries)
  const packageId = crypto.randomUUID()
  const bundleKey = `export-packages/${packageId}.zip`
  const put = await storage.put(bundleKey, zipBuffer, "application/zip")
  // bundleUrl 走权限化下载端点（workspace 归属 + READY 校验），不暴露 /uploads/ 静态路径
  const bundleUrl = `/api/growth/export-packages/${packageId}/download`

  const pkg = await prisma.exportPackage.create({
    data: {
      id: packageId,
      workspaceId,
      publishTaskId: task.id,
      bundleKey,
      bundleUrl,
      manifest: manifest as Prisma.InputJsonValue,
      sizeBytes: zipBuffer.byteLength,
      status: "READY",
      createdBy: actorId,
    },
  })

  // PublishTask 冗余展示列同步（权威在 ExportPackage）
  await prisma.publishTask.update({
    where: { id: task.id },
    data: { exportPackageUrl: bundleUrl, updatedBy: actorId },
  })

  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_EXPORT_PACKAGE_CREATE,
    entityType: "export",
    entityId: pkg.id,
    keyInput: { publishTaskId: task.id, bundleKey, fileCount: files.length },
    metadata: {
      publishTaskId: task.id,
      bundleKey,
      bundleUrl,
      sizeBytes: pkg.sizeBytes,
      fileCount: files.length,
      storageProvider: put.provider,
    },
    riskLevel: "medium",
    detail: `导出包生成：ExportPackage ${pkg.id}（${files.length} 个文件，${pkg.sizeBytes} 字节，provider: ${put.provider}）`,
  })

  return pkg
}
