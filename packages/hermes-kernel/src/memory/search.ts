/**
 * @hermesclaw/hermes-kernel — Memory 检索 + 访问日志
 *
 * 三域归属：Hermes Control Kernel
 *
 * 从 apps/web/src/lib/server/memory-service.ts 的 MemoryService.searchMemory / recordAccess 下沉而来，
 * 剥离 withTraceStep 编排与 logger 依赖：
 *   - searchMemory 仅执行 Prisma contains 查询 + 可选字段权重排序 + topK 校验
 *   - recordAccess 仅写入 MemoryAccessLog
 *   - 不在 search 内部自动 recordAccess（apps/web 包装层决定是否记录，避免双层写入）
 *
 * 设计约定：
 *   - 依赖注入：首参为 prisma
 *   - MEMORY_USE_RELEVANCE_RANK 环境变量控制是否启用字段权重排序（与 apps/web 源一致）
 */

import type { SearchMemoryOpts, RecordAccessInput } from "./types"

/**
 * 搜索记忆
 *
 * 流程：
 *   1. topK 校验：合法范围 1-50，默认 20；非法值回退到 20（对齐 Supermemory 契约）
 *   2. contains 匹配（content OR summary），放宽 take 上限给排序阶段裁剪
 *   3. （可选）字段权重评分 + 时效衰减排序：仅当 MEMORY_USE_RELEVANCE_RANK=true 时启用
 *   4. 截断到 topK 返回
 *
 * 注意：kernel 版本不调用 recordAccess，也不写 trace step。
 *       apps/web 包装层如需记录访问日志，应在调用 searchMemory 后显式调用 recordAccess。
 *
 * @param prisma      Prisma client（依赖注入）
 * @param workspaceId 当前 workspace
 * @param query       关键词
 * @param opts        topK / 透传字段
 */
export async function searchMemory(
  prisma: any,
  workspaceId: string,
  query: string,
  opts?: SearchMemoryOpts,
): Promise<any[]> {
  const rawTopK = opts?.topK ?? 20
  // v3.44.03-dev: topK 上限对齐 SupermemoryRetrieveInputSchema.topK.max=50
  const topK =
    Number.isFinite(rawTopK) && rawTopK >= 1 && rawTopK <= 50
      ? Math.floor(rawTopK)
      : 20

  // Feature flag MEMORY_USE_RELEVANCE_RANK(默认 false)控制是否启用权重排序
  const useRelevanceRank = process.env.MEMORY_USE_RELEVANCE_RANK === "true"

  // 阶段1: contains 匹配(放宽 take 上限,留给排序阶段裁剪)
  const candidateTake = useRelevanceRank ? Math.min(topK * 5, 100) : topK
  const memories = await prisma.memory.findMany({
    where: {
      workspaceId,
      status: "active",
      OR: [
        { content: { contains: query } },
        { summary: { contains: query } },
      ],
    },
    take: candidateTake,
  })

  // 阶段2: 权重评分排序(仅当 Feature flag 开启时)
  let rankedMemories = memories
  if (useRelevanceRank && memories.length > 1) {
    rankedMemories = memories
      .map((m: any) => {
        let score = 0
        // 字段权重: content 2x / summary 1x
        if (m.content?.includes(query)) score += 2
        if (m.summary?.includes(query)) score += 1
        // 时效衰减: 30 天内加分,超过 90 天减分
        const ageDays = m.createdAt
          ? (Date.now() - new Date(m.createdAt).getTime()) / (1000 * 60 * 60 * 24)
          : 999
        if (ageDays < 30) score += 0.5
        else if (ageDays > 90) score -= 0.3
        return { memory: m, score }
      })
      .sort((a: any, b: any) => b.score - a.score)
      .slice(0, topK)
      .map((item: any) => item.memory)
  }

  return rankedMemories
}

/**
 * 记录记忆访问日志（召回时调用）
 *
 * 注意：kernel 版本仅负责写入 MemoryAccessLog，不做任何错误吞没。
 *       apps/web 包装层如需"失败不阻断主链路"语义，应自行 try/catch。
 *
 * @param prisma      Prisma client（依赖注入）
 * @param workspaceId 当前 workspace
 * @param input       访问日志入参
 */
export async function recordAccess(
  prisma: any,
  workspaceId: string,
  input: RecordAccessInput,
): Promise<any> {
  return prisma.memoryAccessLog.create({
    data: {
      workspaceId,
      query: input.query,
      hit: input.hit,
      recalledCount: input.recalledCount,
      memoryId: input.memoryId ?? null,
      sourceTaskId: input.sourceTaskId ?? null,
      sourceStep: input.sourceStep ?? null,
    },
  })
}
