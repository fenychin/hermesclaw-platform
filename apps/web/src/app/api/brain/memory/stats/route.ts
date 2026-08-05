/**
 * GET /api/brain/memory/stats —— 记忆命中/未命中统计(真实数据)
 *
 * P1-5 统一 API: 从 /api/memory/stats 收编到 /api/brain/memory 主管道。
 * 数据源: MemoryAccessLog 聚合 + Memory groupBy(type) + Memory count(frozen)
 *
 * 治理对齐(AGENTS.md):
 * - §6.1 RBAC: VIEWER,强制 workspaceId 隔离
 * - §8.2 /brain 独立管道
 *
 * @module apps/web
 */
import { prisma } from "@/lib/prisma"
import { MemoryService } from "@/lib/server/memory-service"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export const GET = withRBAC(async (_req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId;
    if (!workspaceId) {
      return ApiResponse.apiError("未加入任何工作空间，请联系管理员", 403);
    }
    const stats = await MemoryService.getMemoryStats(workspaceId)

    // PERF(L2): 4 次 count 合并为 1 次 groupBy(by type) + 1 次 count(frozen)
    //   frozen 与 type 正交,无法合并进同一 groupBy
    const [byType, frozenCount] = await Promise.all([
      prisma.memory.groupBy({
        by: ['type'],
        where: { workspaceId, status: { not: "deprecated" } },
        _count: { id: true },
      }),
      prisma.memory.count({ where: { workspaceId, frozen: true, status: { not: "deprecated" } } }),
    ])
    const memoryCounts = {
      short: byType.find((r) => r.type === 'short')?._count.id ?? 0,
      mid: byType.find((r) => r.type === 'mid')?._count.id ?? 0,
      long: byType.find((r) => r.type === 'long')?._count.id ?? 0,
    }

    return ApiResponse.ok({
      ...stats,
      memoryCounts,
      frozenCount,
    })
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取记忆统计失败",
      500,
    )
  }
}, "VIEWER")
