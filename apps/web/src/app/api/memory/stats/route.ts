/**
 * GET /api/memory/stats
 * —— 返回记忆命中/未命中统计（真实数据，禁止前端计算假数字）
 * —— RBAC: VIEWER
 *
 * @deprecated P1-5 统一 API: 已收编到 /api/brain/memory/stats(§8.2 /brain 主管道)。
 *             本端点保留向后兼容,新增调用请使用 /api/brain/memory/stats。
 */
import { MemoryService } from "@/lib/server/memory-service";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import type { WorkspaceContext } from "@/lib/workspace";

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  try {
    const workspaceId = ctx.workspaceId;
    const stats = await MemoryService.getMemoryStats(workspaceId);

    // PERF(L2): 4 次 count 合并为 1 次 groupBy(by type) + 1 次 count(frozen)
    //   frozen 与 type 正交，无法合并进同一 groupBy
    const { prisma } = await import("@/lib/prisma");
    const [byType, frozenCount] = await Promise.all([
      prisma.memory.groupBy({
        by: ['type'],
        where: { workspaceId, status: { not: "deprecated" } },
        _count: { id: true },
      }),
      prisma.memory.count({ where: { workspaceId, frozen: true, status: { not: "deprecated" } } }),
    ]);
    const memoryCounts = {
      short: byType.find((r) => r.type === 'short')?._count.id ?? 0,
      mid: byType.find((r) => r.type === 'mid')?._count.id ?? 0,
      long: byType.find((r) => r.type === 'long')?._count.id ?? 0,
    };

    return ApiResponse.ok({
      ...stats,
      memoryCounts,
      frozenCount,
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取记忆统计失败",
      500
    );
  }
}, "VIEWER");
