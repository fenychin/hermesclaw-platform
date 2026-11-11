/**
 * GET /api/deliverables
 * 我的产物 / 个人资产库（2026-11-03）：列出当前工作空间沉淀的对话交付物
 * （chat 生成并自动落库的 HTML 演示文稿 / 报告 / 文档）。
 *
 * 查询参数：
 * - kind    可选，ppt | report | document，缺省返回全部
 * - limit   可选，默认 50，上限 200
 * - withContent=1 时返回完整 content（预览/下载用单条查询建议用 id）
 * - id      可选，按 id 取单条（withContent=1 时返回全文）
 */
import { ApiResponse } from "@/lib/server/api-response";
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";

const VALID_KINDS = new Set(["ppt", "report", "document"]);

export const GET = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  try {
    const url = new URL(request.url);
    const kindParam = url.searchParams.get("kind") ?? "";
    const idParam = url.searchParams.get("id") ?? "";
    const withContent = url.searchParams.get("withContent") === "1";
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "50") || 50, 1), 200);

    const where: Record<string, unknown> = { workspaceId: ctx.workspaceId };
    if (idParam) where.id = idParam;
    if (kindParam && VALID_KINDS.has(kindParam)) where.kind = kindParam;

    const rows = await prisma.deliverableArtifact.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      select: withContent
        ? {
            id: true, kind: true, format: true, title: true, content: true,
            sourcePrompt: true, conversationId: true, messageId: true,
            createdByUserId: true, createdAt: true, updatedAt: true,
          }
        : {
            id: true, kind: true, format: true, title: true,
            sourcePrompt: true, conversationId: true, messageId: true,
            createdByUserId: true, createdAt: true, updatedAt: true,
            // 列表态返回内容长度与标题预览，避免整表大文本传输
            content: true,
          },
    });

    const items = rows.map((r) => ({
      ...r,
      ...(withContent ? {} : { contentPreview: r.content.slice(0, 280), contentLength: r.content.length, content: undefined }),
    }));

    return ApiResponse.ok({ deliverables: items, total: items.length });
  } catch (error) {
    return ApiResponse.error(error instanceof Error ? error.message : "未知错误", 500);
  }
}, "VIEWER");
