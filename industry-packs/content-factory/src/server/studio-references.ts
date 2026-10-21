/**
 * 营销工作室 · 图生图参考图封送（复刻模板闭环核心）
 *
 * 职责（两段式，DB 快照与字节解析解耦）：
 *   1. 编排期：resolveProductImageAssetIds —— 解析产品图 assetId 列表；
 *      角色排序（封面/产品/头像的逐镜头顺序）由 studio-generation-harness
 *      的 orderReferencesForShot 单源承担（本模块不再维护平行排序实现）。
 *   2. 执行期：loadReferenceDataUrls —— assetId → Asset → media-storage
 *      字节 → base64 data URL（Provider 请求用；单图 ≤ maxBytes、整体 ≤
 *      maxCount，单项失败跳过不阻断主链路）。
 *
 * 授权口径：与 assertAssetUsable 一致 —— 仅 declared 且未归档的图片素材
 * 可作为生成参考（undecided / rejected 硬门禁拒绝）。
 */
import { prisma } from "./host"
import { resolveStorageKey } from "./export-service"
import { getMediaStorage } from "./shared/media-storage"

/** 参考图默认上限：单图 4MB（base64 后约 5.3MB，处于主流图像 API 请求体安全区） */
export const REFERENCE_MAX_BYTES = 4 * 1024 * 1024
/** 参考图默认上限：单任务最多 5 张 */
export const REFERENCE_MAX_COUNT = 5
/** 单产品取图上限（最新优先） */
export const PRODUCT_IMAGE_LIMIT = 2

export interface StudioReferenceDataUrl {
  assetId: string
  kind: string
  dataUrl: string
}

function isImageFileType(fileType: unknown): boolean {
  return typeof fileType === "string" && fileType.startsWith("image/")
}

/**
 * 产品图解析：Asset.productId 关联的最新未归档已授权图片（≤ limit 张）。
 * 产品图是「更换产品」语义的视觉主体，图生图/图生视频的第一参考。
 */
export async function resolveProductImageAssetIds(
  workspaceId: string,
  productId: string,
  limit: number = PRODUCT_IMAGE_LIMIT,
): Promise<string[]> {
  const rows = await prisma.asset.findMany({
    where: {
      workspaceId,
      productId,
      archivedAt: null,
      licenseStatus: "declared",
      fileType: { startsWith: "image/" },
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: { id: true },
  })
  return rows.map((row) => row.id)
}

// ─── 执行期封送 ─────────────────────────────────────────────────

/** storage 字节 → data URL（mime 以 Asset.fileType 为准，缺省 image/png） */
function toDataUrl(buffer: Buffer, fileType: string | null): string {
  const mime = isImageFileType(fileType) ? (fileType as string) : "image/png"
  return `data:${mime};base64,${buffer.toString("base64")}`
}

/**
 * 执行期参考图封送：assetId 列表 → data URL 列表。
 * 单项失败（缺 fileUrl / 读盘异常 / 超 maxBytes）跳过并 console.warn，
 * 绝不阻断生成主链路；全部失败返回空数组（Provider 侧回落文生图/文生视频）。
 */
export async function loadReferenceDataUrls(
  workspaceId: string,
  assetIds: string[],
  options: { maxBytes?: number; maxCount?: number } = {},
): Promise<StudioReferenceDataUrl[]> {
  const ids = assetIds
    .filter((id) => typeof id === "string" && id.trim().length > 0)
    .slice(0, Math.max(1, options.maxCount ?? REFERENCE_MAX_COUNT))
  if (ids.length === 0) return []

  const maxBytes = options.maxBytes ?? REFERENCE_MAX_BYTES
  const assets = (await prisma.asset.findMany({
    where: { workspaceId, id: { in: ids } },
    select: { id: true, fileName: true, fileType: true, fileUrl: true, purpose: true },
  })) as Array<{
    id: string
    fileName: string
    fileType: string | null
    fileUrl: string | null
    purpose: string | null
  }>
  const byId = new Map(assets.map((row) => [row.id, row]))

  const storage = getMediaStorage()
  const out: StudioReferenceDataUrl[] = []
  for (const id of ids) {
    const asset = byId.get(id)
    if (!asset?.fileUrl) {
      console.warn(`[studio-references] 参考图跳过：Asset ${id} 不存在或缺 fileUrl`)
      continue
    }
    try {
      const buffer = await storage.get(resolveStorageKey(asset.fileUrl))
      if (buffer.byteLength > maxBytes) {
        console.warn(
          `[studio-references] 参考图跳过：Asset ${id} 超过单图上限（${buffer.byteLength} > ${maxBytes} bytes）`,
        )
        continue
      }
      out.push({
        assetId: id,
        kind: asset.purpose ?? "reference",
        dataUrl: toDataUrl(buffer, asset.fileType),
      })
    } catch (error) {
      console.warn(
        `[studio-references] 参考图跳过：Asset ${id} 读取失败（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
  }
  return out
}
