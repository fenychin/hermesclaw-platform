import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { getExportPackage } from "@/lib/server/content-factory/export-service"
import { getMediaStorage } from "@/lib/server/growth/media-storage"
import { AppException } from "@/lib/server/exceptions"

/**
 * 导出包下载（M4 安全分发：受权限门禁的下载端点，替代 public 静态路径）
 *
 * - 不走 /uploads/ 静态路径的原因：① Next.js 16 production 静态服务不识别 server
 *   启动后新建的目录（首次导出才创建 uploads/export-packages/，整个目录不可达）；
 *   ② 导出包是内容资产，本就不应匿名静态可达，须过 workspace 归属校验。
 * - 读取与后端解耦：按 bundleKey 回源 getMediaStorage()（local/oss 同接口）。
 */
export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
  routeContext: RouteContext<{ id: string }>,
) => {
  const { id } = await routeContext.params
  const pkg = await getExportPackage(ctx.workspaceId, id)
  if (pkg.status !== "READY") {
    throw new AppException("EXPORT_PACKAGE_NOT_READY", `ExportPackage 状态 ${pkg.status}，不可下载`, 409)
  }
  const content = await getMediaStorage().get(pkg.bundleKey)
  return new Response(new Uint8Array(content), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(content.byteLength),
      "Content-Disposition": `attachment; filename="export-${pkg.publishTaskId}-${pkg.id}.zip"`,
      "Cache-Control": "private, no-store",
    },
  })
}, "VIEWER")
