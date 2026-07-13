/**
 * @hermesclaw/hermes-kernel — memoryRead
 *
 * 三域归属：Hermes Control Kernel
 *
 * 从原 memory/index.ts 拆分而来，行为保持不变。
 */

export async function memoryRead(
  prisma: any,
  workspaceId: string,
  params: { scope?: string | null; projectId?: string | null; page?: number; limit?: number; topK?: number }
) {
  // v3.44.13-dev: topK 路径 (CLAUDE.md §16.3.3 #2 缺口修复)。
  // 注意：kernel 不能 import apps/web/MemoryService（违反 §3.2 目录边界），
  // 所以 topK 路径只能用 Prisma contains + createAt desc，与 L5 MemoryService.searchMemory 的
  // 字段权重 / 时效衰减排序不一致是显式妥协。M12 路线图统一走 Supermemory 后补齐。
  if (params.topK && params.topK > 0) {
    const topK = Math.min(Math.max(1, Math.floor(params.topK)), 50)
    const where: Record<string, any> = { workspaceId, status: "active" }
    if (params.projectId) where.projectId = params.projectId

    const memories = await prisma.memory.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: topK,
    })

    const serialized = memories.map((m: any) => {
      let parsedTags = []
      try {
        parsedTags = JSON.parse(m.tags || "[]")
      } catch {}

      return {
        id: m.id,
        workspaceId: m.workspaceId,
        projectId: m.projectId,
        type: m.type,
        content: m.content.length > 200 ? m.content.substring(0, 200) + "..." : m.content,
        rawContent: m.content,
        summary: m.summary,
        source: m.source,
        tags: parsedTags,
        version: m.version,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      }
    })

    return { memories: serialized, total: serialized.length, topK, mode: "kernel-topK" as const }
  }

  const page = params.page || 1
  const limit = params.limit || 30
  const skip = (page - 1) * limit

  const where: Record<string, any> = {
    workspaceId,
    status: "active",
  }

  if (params.scope) {
    if (params.scope === "org") {
      where.type = "long"
    } else if (params.scope === "project") {
      where.type = "mid"
      if (params.projectId) {
        where.projectId = params.projectId
      }
    } else if (params.scope === "session") {
      where.type = "short"
    }
  } else if (params.projectId) {
    where.projectId = params.projectId
  }

  const [memories, total] = await Promise.all([
    prisma.memory.findMany({
      where,
      include: {
        _count: {
          select: { revisions: true },
        },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.memory.count({ where }),
  ])

  const serialized = memories.map((m: any) => {
    let parsedTags = []
    try {
      parsedTags = JSON.parse(m.tags || "[]")
    } catch {}

    return {
      id: m.id,
      workspaceId: m.workspaceId,
      projectId: m.projectId,
      type: m.type,
      content: m.content.length > 200 ? m.content.substring(0, 200) + "..." : m.content,
      rawContent: m.content,
      summary: m.summary,
      source: m.source,
      tags: parsedTags,
      version: m.version,
      revisionCount: m._count.revisions,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    }
  })

  return { memories: serialized, total, page, limit }
}
