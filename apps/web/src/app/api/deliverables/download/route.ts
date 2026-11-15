/**
 * GET /api/deliverables/download
 * 「我的产物」下载（2026-11-03）：按 id 取沉淀的 HTML 交付物，
 * format=pptx 时服务端转换为真正的 PowerPoint 文件（默认），
 * format=html 时返回原始 HTML 文档。
 *
 * 查询参数：
 * - id      必填，DeliverableArtifact id
 * - format  可选，pptx（默认）| html
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { htmlToPptx } from "@/lib/server/html-to-pptx";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Content-Disposition：中文文件名用 RFC 5987 filename*，ASCII 兜底 filename */
function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "download";
  const encoded = encodeURIComponent(filename).replace(/['()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") ?? "";
    const format = (url.searchParams.get("format") ?? "pptx").toLowerCase();
    if (!id) return ApiResponse.error("缺少 id 参数", 400);

    const artifact = await prisma.deliverableArtifact.findFirst({
      where: { id, workspaceId: ctx.workspaceId },
      select: { title: true, format: true, content: true },
    });
    if (!artifact) return ApiResponse.error("产物不存在", 404);

    const safeTitle = (artifact.title || "未命名产物").replace(/[\\/:*?"<>|\r\n]/g, "_").slice(0, 80);

    if (format === "html") {
      return new Response(artifact.content, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": contentDisposition(`${safeTitle}.html`),
        },
      });
    }

    // 默认 pptx：HTML deck → PowerPoint 二进制（转换失败降级返回 500 明确报错）
    const { buffer, slideCount } = await htmlToPptx(artifact.content, artifact.title);
    logger.info("[deliverables] pptx 转换完成", { id, slideCount, bytes: buffer.length });

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": PPTX_MIME,
        "Content-Disposition": contentDisposition(`${safeTitle}.pptx`),
        "Content-Length": String(buffer.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    logger.warn("[deliverables] 下载失败", { error: error instanceof Error ? error.message : String(error) });
    return ApiResponse.error(error instanceof Error ? error.message : "转换失败", 500);
  }
}, "VIEWER");
