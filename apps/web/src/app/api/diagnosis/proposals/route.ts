import { buildWorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

/**
 * 诊断罗盘 V2 · 历史方案列表（独立诊断方案库）
 * GET /api/diagnosis/proposals?limit=50 —— 按创建时间倒序，仅返回元信息（不含全文）
 */

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request);
    const url = new URL(request.url);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));

    const rows = await prisma.compassProposal.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        title: true,
        clientName: true,
        country: true,
        packageMode: true,
        industryName: true,
        surveyMode: true,
        engine: true,
        fallbackUsed: true,
        createdAt: true,
      },
    });

    return Response.json({ proposals: rows });
  } catch (err) {
    logger.warn("[compass/proposals] 历史方案列表查询失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "历史方案查询失败" }, { status: 500 });
  }
}
