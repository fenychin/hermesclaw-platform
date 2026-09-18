import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getAsset } from "@/lib/server/content-factory/asset-service"
import { resolveStorageKey } from "@/lib/server/content-factory/export-service"
import { getMediaStorage } from "@/lib/server/growth/media-storage"
import { AppException } from "@/lib/server/exceptions"

/**
 * Asset 产物文件下载（权限化下载端点，替代 /uploads/ 静态路径）
 *
 * 不走 /uploads/ 静态路径的原因（同 M4 export-packages/download）：
 *   ① Next.js production 静态服务只 serve build 时已存在的 public 文件，
 *      运行时新增的产物（generation/assets 运行期落盘）不可达 → 404；
 *   ② 产物是内容资产，本就不应匿名静态可达，须过 workspace 归属校验。
 * - 回源与后端解耦：fileUrl → resolveStorageKey → getMediaStorage()（local/oss 同接口）。
 * - inline 语义：产物（svg/图片/视频）支持浏览器直接预览，文件名按 RFC 5987 编码。
 */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const asset = await getAsset(ctx.workspaceId, id)
  if (!asset.fileUrl) {
    throw new AppException("ASSET_FILE_MISSING", `Asset ${id} 缺少 fileUrl，无产物文件可下载`, 404)
  }
  let content: Buffer
  try {
    content = await getMediaStorage().get(resolveStorageKey(asset.fileUrl))
  } catch (err) {
    throw new AppException(
      "ASSET_FILE_UNREADABLE",
      `Asset ${id} 文件读取失败（${asset.fileUrl}）：${err instanceof Error ? err.message : String(err)}`,
      404,
    )
  }
  const safeFileName = encodeURIComponent(asset.fileName)
  return new Response(new Uint8Array(content), {
    status: 200,
    headers: {
      "Content-Type": asset.fileType || "application/octet-stream",
      "Content-Length": String(content.byteLength),
      "Content-Disposition": `inline; filename*=UTF-8''${safeFileName}`,
      "Cache-Control": "private, no-store",
    },
  })
}, "VIEWER")
