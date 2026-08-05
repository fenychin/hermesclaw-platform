/**
 * GET /api/brain/memory/search —— 记忆 topK 检索
 *
 * P1-5 统一 API: 从 /api/memory/search 收编到 /api/brain/memory 主管道。
 * 评分逻辑与原 /api/memory/search 保持一致(tag +3 / summary +2 / content +1 / confidence 加权)。
 *
 * 治理对齐(AGENTS.md):
 * - §6.1 RBAC: 强制 workspaceId 隔离(withRBAC + ctx.workspaceId)
 * - §3.5 推理透明化: 仅返回与查询相关的字段
 * - §8.2 /brain 独立管道
 *
 * M12 升级路径: 替换为向量检索(pgvector / qdrant)
 *
 * @module apps/web
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { withRBAC } from "@/lib/server/api-handler"
import { ApiResponse } from "@/lib/server/api-response"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 评分(命中位置加权 + 置信度)
 */
function scoreMemory(memory: {
  content: string
  summary: string
  tags: string
  confidence: number
  updatedAt: Date
}, queryLower: string): number {
  let score = 0
  const contentLower = memory.content.toLowerCase()
  const summaryLower = memory.summary.toLowerCase()

  // 1. tag 命中(强信号)
  try {
    const tags = JSON.parse(memory.tags) as string[]
    for (const t of tags) {
      if (t.toLowerCase().includes(queryLower)) score += 3
    }
  } catch {
    // tags 解析失败忽略
  }

  // 2. summary 命中
  if (summaryLower.includes(queryLower)) score += 2

  // 3. content 命中(弱信号)
  if (contentLower.includes(queryLower)) score += 1

  // 4. confidence 加权(0 ~ +0.5)
  score += memory.confidence * 0.5

  return score
}

export const GET = withRBAC(async (req: Request, ctx: any) => {
  try {
    const { searchParams } = new URL(req.url)
    const query = (searchParams.get("q") ?? "").trim()
    const topK = Math.min(Math.max(parseInt(searchParams.get("topK") ?? "10", 10), 1), 50)
    const type = searchParams.get("type") // short | mid | long | null

    if (!query) {
      return ApiResponse.apiError("查询参数 q 不能为空", 400)
    }

    const queryLower = query.toLowerCase()
    const workspaceId = ctx.workspaceId
    if (!workspaceId) {
      return ApiResponse.apiError("未加入任何工作空间，请联系管理员", 403)
    }

    // 1. 先用 contains 粗筛(DB 端),避免全表加载
    const where: Record<string, unknown> = {
      workspaceId,
      status: "active",
      frozen: false,
      OR: [
        { content: { contains: query, mode: "insensitive" } },
        { summary: { contains: query, mode: "insensitive" } },
        { tags: { contains: query } },
      ],
    }
    if (type) where.type = type

    const candidates = await prisma.memory.findMany({
      where,
      take: 200, // 硬上限,避免 topK 扫描爆炸
      orderBy: { updatedAt: "desc" },
    })

    // 2. 在候选集中计算 score
    const scored = candidates
      .map((m) => ({
        memory: m,
        score: scoreMemory(
          {
            content: m.content,
            summary: m.summary,
            tags: m.tags,
            confidence: m.confidence,
            updatedAt: m.updatedAt,
          },
          queryLower,
        ),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)

    return ApiResponse.ok({
      query,
      topK,
      totalCandidates: candidates.length,
      matches: scored.map((s) => {
        let parsedTags: string[] = []
        try {
          parsedTags = JSON.parse(s.memory.tags)
        } catch {
          // ignore
        }
        return {
          id: s.memory.id,
          type: s.memory.type,
          summary: s.memory.summary,
          contentPreview:
            s.memory.content.length > 200
              ? s.memory.content.substring(0, 200) + "..."
              : s.memory.content,
          tags: parsedTags,
          confidence: s.memory.confidence,
          source: s.memory.source,
          relatedProject: s.memory.relatedProject,
          relatedAgent: s.memory.relatedAgent,
          projectId: s.memory.projectId,
          version: s.memory.version,
          score: Number(s.score.toFixed(3)),
          updatedAt: s.memory.updatedAt.toISOString(),
        }
      }),
      mode: "db-keyword",
      upgradeHint: "M12 升级为向量检索 (pgvector / qdrant)",
    })
  } catch (error) {
    logger.error("GET /api/brain/memory/search: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    return ApiResponse.apiError("服务器内部错误", 500)
  }
}, "VIEWER")
