/**
 * 记忆业务逻辑服务层 (MemoryService)
 * —— 实现 mid/long 级别记忆更新时的知识修订版本化 (KCL 机制)，保证数据库事务一致性。
 * —— 符合与 PRD 8.2 / AGENTS.md 第五章的治理审计及隔离规范。
 */
import { prisma } from "@/lib/prisma"
import crypto from "crypto"
import { writeAuditLog } from "./audit"
import { withTraceStep } from "./reasoning-trace"
import { logger } from "@/lib/logger"
import type { ReasoningTrace } from "@hermesclaw/event-contracts"
import { SKILL_DRAFT_VERSION } from "@hermesclaw/event-contracts"

export interface CreateMemoryInput {
  type: string
  content: string
  summary: string
  source: string
  relatedProject?: string | null
  relatedAgent?: string | null
  confidence?: number
  frozen?: boolean
  tags?: string[]
  projectId?: string | null
  proposalId?: string | null // 关联升级提案 ID
}

export interface UpdateMemoryInput {
  type?: string
  content?: string
  summary?: string
  source?: string
  relatedProject?: string | null
  relatedAgent?: string | null
  confidence?: number
  frozen?: boolean
  tags?: string[]
  projectId?: string | null
  reason?: string // 变更原因 (KCL)
  proposalId?: string | null // 关联升级提案 ID
}

/** 是否需要版本化快照（仅限制 mid 或 long 类型的记忆发生了内容性更改） */
export function shouldVersion(
  type: string,
  changes: { content?: unknown; summary?: unknown; confidence?: unknown },
): boolean {
  if (type !== "mid" && type !== "long") return false
  return (
    changes.content !== undefined ||
    changes.summary !== undefined ||
    changes.confidence !== undefined
  )
}

/**
 * 核心记忆 Service 层实现
 */
export class MemoryService {
  /**
   * 创建记忆
   * —— 写入 Memory 的同时强制在同一个数据库事务中原子写入 MemoryRevision 初始快照 (version = 1)
   */
  static async createMemory(
    workspaceId: string,
    input: CreateMemoryInput,
    actor: string,
  ) {
    const memory = await prisma.$transaction(async (tx) => {
      const memoryId = crypto.randomUUID()
      const tagsJson = JSON.stringify(input.tags || [])

      const newMemory = await tx.memory.create({
        data: {
          id: memoryId,
          workspaceId,
          type: input.type,
          content: input.content,
          summary: input.summary,
          source: input.source,
          relatedProject: input.relatedProject ?? null,
          relatedAgent: input.relatedAgent ?? null,
          confidence: input.confidence ?? 0.8,
          frozen: input.frozen ?? false,
          tags: tagsJson,
          projectId: input.projectId ?? null,
          version: 1,
          status: "active",
        },
      })

      // 强制写入首条修订快照作为初始版本
      await tx.memoryRevision.create({
        data: {
          workspaceId,
          memoryId: newMemory.id,
          version: 1,
          content: newMemory.content,
          summary: newMemory.summary,
          confidence: newMemory.confidence,
          editedBy: actor,
          reason: "初始创建",
          proposalId: input.proposalId ?? null,
        },
      })

      return newMemory
    })

    // 事务成功后自动追加审计日志留痕（防止因审计接口本身故障阻断主业务）
    await writeAuditLog({
      actor,
      action: "create.memory",
      targetType: "memory",
      targetId: memory.id,
      detail: `${memory.type} · ${memory.summary}`,
      riskLevel: "low",
      workspaceId,
    }).catch((err: unknown) => {
      console.error("[MemoryService] Failed to write audit log for createMemory:", err)
    })

    return memory
  }

  /**
   * 更新记忆
   * —— 针对 mid/long 级别的记忆，如果发生了内容变更，在同一个数据库事务中先写入修订快照，再累加 version 并保存最新值
   */
  static async updateMemory(
    workspaceId: string,
    id: string,
    input: UpdateMemoryInput,
    actor: string,
  ) {
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.memory.findUnique({
        where: { id },
      })

      if (!existing) {
        throw new Error("Memory not found")
      }

      if (existing.workspaceId !== workspaceId) {
        throw new Error("Unauthorized workspace access to this memory")
      }

      const nextData: Record<string, unknown> = {}

      if (input.type !== undefined) nextData.type = input.type
      if (input.content !== undefined) nextData.content = input.content
      if (input.summary !== undefined) nextData.summary = input.summary
      if (input.source !== undefined) nextData.source = input.source
      if (input.relatedProject !== undefined) nextData.relatedProject = input.relatedProject
      if (input.relatedAgent !== undefined) nextData.relatedAgent = input.relatedAgent
      if (input.confidence !== undefined) nextData.confidence = input.confidence
      if (input.frozen !== undefined) nextData.frozen = input.frozen
      if (input.projectId !== undefined) nextData.projectId = input.projectId
      if (input.tags !== undefined) nextData.tags = JSON.stringify(input.tags)

      // 校验并执行版本化逻辑
      if (shouldVersion(existing.type, nextData)) {
        // 先为当前未修改前的数据版本拍摄快照写入 MemoryRevision
        await tx.memoryRevision.create({
          data: {
            workspaceId,
            memoryId: existing.id,
            version: existing.version,
            content: existing.content,
            summary: existing.summary,
            confidence: existing.confidence,
            editedBy: actor,
            reason: input.reason ?? "更新记忆内容",
            proposalId: input.proposalId ?? null,
          },
        })
        // version 属性自增 +1
        nextData.version = existing.version + 1
      }

      const updatedMemory = await tx.memory.update({
        where: { id },
        data: nextData,
      })

      return updatedMemory
    })

    // 事务成功后自动追加审计日志留痕
    await writeAuditLog({
      actor,
      action: "update.memory",
      targetType: "memory",
      targetId: updated.id,
      detail: `${updated.type} · ${updated.summary} (version: ${updated.version})`,
      riskLevel: "low",
      workspaceId,
    }).catch((err: unknown) => {
      console.error("[MemoryService] Failed to write audit log for updateMemory:", err)
    })

    return updated
  }

  /**
   * 删除记忆
   */
  static async deleteMemory(workspaceId: string, id: string, actor: string) {
    const deleted = await prisma.$transaction(async (tx) => {
      const existing = await tx.memory.findUnique({ where: { id } })
      if (!existing) {
        throw new Error("Memory not found")
      }
      if (existing.workspaceId !== workspaceId) {
        throw new Error("Unauthorized workspace access to this memory")
      }
      await tx.memory.delete({ where: { id } })
      return existing
    })

    // 事务成功后自动追加审计日志留痕
    await writeAuditLog({
      actor,
      action: "delete.memory",
      targetType: "memory",
      targetId: id,
      detail: `${deleted.type} · ${deleted.summary}`,
      riskLevel: "medium",
      workspaceId,
    }).catch((err: unknown) => {
      console.error("[MemoryService] Failed to write audit log for deleteMemory:", err)
    })
  }

  /**
   * 搜索记忆
   *
   * @param workspaceId 当前 workspace
   * @param query 关键词
   * @param opts.topK 返回上限，默认 20，合法范围 1-50（对齐 Supermemory 契约）。
   *                   topK=0 视为非法，回退到 20。
   */
  static async searchMemory(
    workspaceId: string,
    query: string,
    opts?: { topK?: number; trace?: ReasoningTrace; sourceTaskId?: string; sourceStep?: string },
  ) {
    const trace = opts?.trace
    const rawTopK = opts?.topK ?? 20
    // v3.44.03-dev: topK 上限对齐 SupermemoryRetrieveInputSchema.topK.max=50
    const topK = Number.isFinite(rawTopK) && rawTopK >= 1 && rawTopK <= 50
      ? Math.floor(rawTopK)
      : 20
    return withTraceStep(
      trace,
      {
        type: 'memory.recall',
        label: '调取相关记忆',
        inputs: { query, topK },
      },
      async (step) => {
        // 子任务2 修复:contains 匹配 → 字段权重评分 → 时效衰减 → take(topK)
        // Feature flag MEMORY_USE_RELEVANCE_RANK(默认 false)控制是否启用权重排序
        const useRelevanceRank = process.env.MEMORY_USE_RELEVANCE_RANK === 'true'

        // 阶段1:contains 匹配(放宽 take 上限,留给排序阶段裁剪)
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

        // 阶段2:权重评分排序(仅当 Feature flag 开启时)
        let rankedMemories = memories
        if (useRelevanceRank && memories.length > 1) {
          rankedMemories = memories
            .map(m => {
              let score = 0
              // 字段权重:content 2x / summary 1x
              if (m.content?.includes(query)) score += 2
              if (m.summary?.includes(query)) score += 1
              // 时效衰减:30 天内加分,超过 90 天减分
              const ageDays = m.createdAt
                ? (Date.now() - new Date(m.createdAt).getTime()) / (1000 * 60 * 60 * 24)
                : 999
              if (ageDays < 30) score += 0.5
              else if (ageDays > 90) score -= 0.3
              return { memory: m, score }
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, topK)
            .map(item => item.memory)
        }

        // 阶段3:记录 MemoryAccessLog(子任务2 修复:recordAccess callsite 从 0 → 1)
        // 静默但记录:失败不阻断主链路,但写 logger.warn 带 workspaceId 和 query 摘要
        try {
          await MemoryService.recordAccess(workspaceId, {
            query,
            hit: rankedMemories.length > 0,
            recalledCount: rankedMemories.length,
            sourceTaskId: opts?.sourceTaskId,
            sourceStep: opts?.sourceStep,
          })
        } catch (err) {
          logger.warn('[MemoryService] recordAccess 失败,不阻断检索主链路', {
            service: 'memory-service',
            workspaceId,
            queryExcerpt: query.slice(0, 50),
            error: err instanceof Error ? err.message : String(err),
          })
        }

        step._pendingUpdate = {
          outputs: { recalledCount: rankedMemories.length, appliedTopK: topK, useRelevanceRank },
          dataSources: rankedMemories.slice(0, 5).map(m => ({
            type: 'memory' as const,
            id: m.id,
            label: m.summary ?? m.type,
            excerpt: m.content?.slice(0, 100),
          })),
        }

        return rankedMemories
      }
    )
  }

  /**
   * 中短期记忆压缩升格 (compressMemories)
   * 将关联项目空间的 active mid 记忆合并，LLM 提炼并升格为全局性的 long 长期记忆
   */
  static async compressMemories(workspaceId: string, projectId: string, actor: string) {
    // 1. 查询该项目下所有活跃的、未冻结的 mid 中期记忆
    const midMemories = await prisma.memory.findMany({
      where: {
        workspaceId,
        projectId,
        type: "mid",
        status: "active",
        frozen: false,
      },
    });

    if (midMemories.length === 0) return null;

    let summary = "";
    let content = "";

    try {
      const { resolveLlmProvider, callDeepSeekJson } = await import("./llm-provider");
      const { provider, model } = resolveLlmProvider();

      const prompt = `你是一个长期记忆提炼助手。下面是关于某项目空间的多条零碎中期记忆，请将它们合并、提炼并抽象为一条完整的、高抽象度的长期全局记忆。
中期记忆列表：
${midMemories.map((m, idx) => `[${idx + 1}] Summary: ${m.summary}\nContent: ${m.content}`).join("\n\n")}

请输出一个合规的 JSON，不要任何 Markdown 标记：
{
  "summary": "合并后的长期记忆精炼摘要",
  "content": "合并后的长期记忆具体内容（高抽象度、跨场景）"
}`;
      const res = await callDeepSeekJson({
        systemPrompt: "你是一个记忆处理助手，只输出 JSON。",
        userPrompt: prompt,
        model,
      }) as { summary?: string; content?: string } | null;

      if (res && res.summary && res.content) {
        summary = res.summary;
        content = res.content;
      } else {
        throw new Error("Invalid LLM response structure");
      }
    } catch (err: any) {
      logger.warn("[compressMemories] LLM 记忆压缩失败，降级至拼接规则", { error: err.message });
      summary = `项目记忆合并升格 (${projectId})`;
      content = `本条长期记忆是由中期记忆合并提炼生成：\n` + midMemories.map(m => `- [${m.summary}] ${m.content}`).join("\n");
    }

    // 2. 事务原子写入：将旧的中期记忆归档，并创建新的升格长期记忆
    const newMemory = await prisma.$transaction(async (tx) => {
      // 归档中期记忆
      await tx.memory.updateMany({
        where: { id: { in: midMemories.map(m => m.id) } },
        data: { status: "archived" },
      });

      const newId = crypto.randomUUID();
      const created = await tx.memory.create({
        data: {
          id: newId,
          workspaceId,
          type: "long",
          content,
          summary,
          source: "system",
          confidence: 0.9,
          frozen: false,
          tags: JSON.stringify(["compressed", "升格记忆"]),
          version: 1,
          status: "active",
        },
      });

      // 写入修订历史
      await tx.memoryRevision.create({
        data: {
          workspaceId,
          memoryId: newId,
          version: 1,
          content,
          summary,
          confidence: 0.9,
          editedBy: actor,
          reason: "由系统评估自动中期记忆压缩升格",
        },
      });

      return created;
    });

    // 写入审计日志 (action: 'compress.memory')
    await writeAuditLog({
      actor,
      action: "compress.memory",
      targetType: "memory",
      targetId: newMemory.id,
      detail: `成功将 ${midMemories.length} 条中期记忆压缩并升格为长期记忆: ${summary}`,
      riskLevel: "low",
      workspaceId,
    }).catch(() => {});

    return newMemory;
  }

  /**
   * 长期记忆去重与自动摘要合并 (mergeDuplicateMemories)
   * 检索活跃的 long 记忆，使用 LLM 判别并合并相同语义下的冗余知识片段，融合成精炼的 long 记忆
   */
  static async mergeDuplicateMemories(workspaceId: string, actor: string) {
    // 1. 查询该工作区下所有活跃的、未冻结的 long 长期记忆
    const longMemories = await prisma.memory.findMany({
      where: {
        workspaceId,
        type: "long",
        status: "active",
        frozen: false,
      },
    });

    if (longMemories.length < 2) return null;

    interface MergeResultItem {
      summary: string;
      content: string;
      mergedFromIds: string[];
    }

    let mergedItems: MergeResultItem[] = [];

    try {
      const { resolveLlmProvider, callDeepSeekJson } = await import("./llm-provider");
      const { provider, model } = resolveLlmProvider();

      const prompt = `下面是当前工作区内所有的活跃长期记忆。请找出其中关于同一个事实、同一项规则、或是同一类领域知识的重复/冗余记忆，并把它们进行语义融合，输出精炼后的长期记忆。
对于不重复、不冗余的记忆，请原样保留。

记忆列表：
${longMemories.map(m => `ID: ${m.id}\nSummary: ${m.summary}\nContent: ${m.content}`).join("\n\n")}

请返回融合去重后的记忆列表，只输出 JSON，不要任何 Markdown 标记。格式如下：
{
  "merged": [
    {
      "summary": "提炼后的摘要",
      "content": "提炼后的内容",
      "mergedFromIds": ["id1", "id2"] // 该条融合记忆由哪几条原始记忆合并而来。若没有合并，则填其自身单 ID
    }
  ]
}`;
      const res = await callDeepSeekJson({
        systemPrompt: "你是一个长期记忆融合助手，只输出 JSON。",
        userPrompt: prompt,
        model,
      }) as { merged?: MergeResultItem[] } | null;

      if (res && Array.isArray(res.merged)) {
        mergedItems = res.merged;
      } else {
        throw new Error("Invalid LLM response structure");
      }
    } catch (err: any) {
      logger.warn("[mergeDuplicateMemories] LLM 记忆融合失败，降级至兜底合并", { error: err.message });
      // 降级保底：合并最后创建的两条活跃记忆（假定它们为冗余）
      const lastTwo = longMemories.slice(-2);
      mergedItems = [
        {
          summary: `融合记忆: ${lastTwo[0].summary} & ${lastTwo[1].summary}`,
          content: `这是由以下冗余长期记忆语义去重融合而成：\n1. ${lastTwo[0].content}\n2. ${lastTwo[1].content}`,
          mergedFromIds: lastTwo.map(m => m.id),
        }
      ];
    }

    // 2. 事务写入：对被合并的旧记忆归档，并新建融合后的记忆
    const result = await prisma.$transaction(async (tx) => {
      const archiveIds: string[] = [];
      const createdMemories = [];

      for (const item of mergedItems) {
        if (item.mergedFromIds && item.mergedFromIds.length > 1) {
          archiveIds.push(...item.mergedFromIds);

          const newId = crypto.randomUUID();
          const created = await tx.memory.create({
            data: {
              id: newId,
              workspaceId,
              type: "long",
              content: item.content,
              summary: item.summary,
              source: "system",
              confidence: 0.9,
              frozen: false,
              tags: JSON.stringify(["merged", "去重记忆"]),
              version: 1,
              status: "active",
            },
          });

          await tx.memoryRevision.create({
            data: {
              workspaceId,
              memoryId: newId,
              version: 1,
              content: item.content,
              summary: item.summary,
              confidence: 0.9,
              editedBy: actor,
              reason: "跨项目重复记忆语义融合去重",
            },
          });

          createdMemories.push(created);
        }
      }

      if (archiveIds.length > 0) {
        await tx.memory.updateMany({
          where: { id: { in: archiveIds } },
          data: { status: "archived" },
        });
      }

      return createdMemories;
    });

    if (result.length > 0) {
      await writeAuditLog({
        actor,
        action: "merge.memory",
        targetType: "memory",
        targetId: result[0].id,
        detail: `成功对 ${result.length * 2} 条冗余长期记忆进行去重与融合。`,
        riskLevel: "low",
        workspaceId,
      }).catch(() => {});
    }

    return result;
  }

  // 分页列表（含完整版本链 + 来源追踪）
  static async listMemories(workspaceId: string, type: 'short' | 'mid' | 'long', page = 1, pageSize = 20) {
    return prisma.memory.findMany({
      where: { workspaceId, type, status: { not: 'deprecated' } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { revisions: { orderBy: { version: 'desc' } } }
    })
  }

  // 软删除（中/长期）
  static async softDeleteMemory(id: string, workspaceId: string) {
    return prisma.memory.update({
      where: { id, workspaceId },
      data: { status: 'deprecated' }
    })
  }

  // 物理删除（短期专用）
  static async hardDeleteMemory(id: string, workspaceId: string) {
    return prisma.memory.delete({ where: { id, workspaceId } })
  }

  /**
   * 获取记忆命中/未命中统计
   * —— 从 MemoryAccessLog 聚合真实数据，禁止前端计算假数字
   */
  static async getMemoryStats(workspaceId: string) {
    // PERF(L2): 3 次 count + 1 次未使用的 groupBy → 1 次 groupBy(by hit)
    //   total = hit + miss，原 byTypeRows(memoryId not null) 未在 return 中使用，属死查询
    const byHit = await prisma.memoryAccessLog.groupBy({
      by: ['hit'],
      where: { workspaceId },
      _count: { id: true },
    })
    const hitCount = byHit.find((r) => r.hit === true)?._count.id ?? 0
    const missCount = byHit.find((r) => r.hit === false)?._count.id ?? 0
    const totalAccess = hitCount + missCount
    const hitRate = totalAccess > 0 ? hitCount / totalAccess : 0

    return {
      totalAccess,
      hitCount,
      missCount,
      hitRate: Math.round(hitRate * 10000) / 10000, // 保留 4 位小数
    }
  }

  /**
   * 冻结 / 解冻记忆
   * —— 仅 ADMIN 可操作，写入 AuditLog
   */
  static async freezeMemory(
    workspaceId: string,
    id: string,
    frozen: boolean,
    actor: string,
    reason?: string,
    workflowRunId?: string,
  ) {
    const memory = await prisma.$transaction(async (tx) => {
      const existing = await tx.memory.findUnique({ where: { id } })
      if (!existing) throw new Error("Memory not found")
      if (existing.workspaceId !== workspaceId) throw new Error("Unauthorized workspace access")

      const updated = await tx.memory.update({
        where: { id },
        data: { frozen },
      })

      // 冻结/解冻写入修订快照
      await tx.memoryRevision.create({
        data: {
          workspaceId,
          memoryId: id,
          version: existing.version,
          content: existing.content,
          summary: existing.summary,
          confidence: existing.confidence,
          editedBy: actor,
          reason: reason ?? (frozen ? "管理员冻结记忆" : "管理员解冻记忆"),
        },
      })

      return updated
    })

    // 审计日志 — 绑定来源上下文
    const action = frozen ? "memory.frozen" : "memory.unfrozen"
    const contextSource = workflowRunId ?? memory.workflowRunId ?? "direct-admin-action"
    await writeAuditLog({
      actor,
      action,
      targetType: "memory",
      targetId: memory.id,
      detail: `${memory.type} · ${memory.summary} — ${frozen ? "已冻结" : "已解冻"}${reason ? `（原因：${reason}）` : ""}`,
      riskLevel: "low",
      workspaceId,
      workflowRunId: contextSource === "direct-admin-action" ? undefined : contextSource,
      contextSnapshot: {
        frozen,
        memoryVersion: memory.version,
        source: contextSource,
      },
    }).catch((err: unknown) => {
      console.error(`[MemoryService] Failed to write audit log for ${action}:`, err)
    })

    return memory
  }

  /**
   * 记录记忆访问日志（召回时调用）
   */
  static async recordAccess(
    workspaceId: string,
    input: {
      query: string
      hit: boolean
      recalledCount: number
      memoryId?: string
      sourceTaskId?: string
      sourceStep?: string
    },
  ) {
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

  /**
   * 获取知识缺口列表
   */
  static async listKnowledgeGaps(
    workspaceId: string,
    status?: 'open' | 'filling' | 'filled' | 'dismissed',
    type?: string,
  ) {
    const where: Record<string, unknown> = { workspaceId }
    if (status) where.status = status
    if (type) where.type = type

    return prisma.knowledgeGap.findMany({
      where,
      orderBy: [{ priority: 'asc' as const }, { createdAt: 'desc' as const }],
    })
  }

  /**
   * 创建知识缺口
   */
  static async createKnowledgeGap(
    workspaceId: string,
    input: {
      type: string
      title: string
      description: string
      impact: string
      affectedWorkflows?: string[]
      suggestedSource?: string
      priority?: string
    },
  ) {
    const gap = await prisma.knowledgeGap.create({
      data: {
        workspaceId,
        type: input.type,
        title: input.title,
        description: input.description,
        impact: input.impact,
        affectedWorkflows: input.affectedWorkflows ? JSON.stringify(input.affectedWorkflows) : null,
        suggestedSource: input.suggestedSource ?? null,
        priority: input.priority ?? 'medium',
        status: 'open',
      },
    })

    return gap
  }

  /**
   * 更新知识缺口状态
   */
  static async updateKnowledgeGapStatus(
    workspaceId: string,
    id: string,
    status: 'open' | 'filling' | 'filled' | 'dismissed',
    filledByTaskId?: string,
  ) {
    const gap = await prisma.knowledgeGap.findUnique({ where: { id } })
    if (!gap) throw new Error("KnowledgeGap not found")
    if (gap.workspaceId !== workspaceId) throw new Error("Unauthorized workspace access")

    return prisma.knowledgeGap.update({
      where: { id },
      data: {
        status,
        filledByTaskId: filledByTaskId ?? null,
      },
    })
  }

  /**
   * 增强版记忆列表 — 包含完整修订历史、来源任务追踪
   */
  static async enhancedListMemories(
    workspaceId: string,
    params: {
      type?: 'short' | 'mid' | 'long'
      projectId?: string
      status?: string
      search?: string
      frozen?: boolean
      page?: number
      pageSize?: number
    } = {},
  ) {
    const page = params.page ?? 1
    const pageSize = params.pageSize ?? 20
    const skip = (page - 1) * pageSize

    const where: Record<string, unknown> = {
      workspaceId,
      status: params.status ?? { not: 'deprecated' } as any,
    }
    if (params.type) where.type = params.type
    if (params.projectId) where.projectId = params.projectId
    if (params.frozen !== undefined) where.frozen = params.frozen
    if (params.search) {
      where.OR = [
        { content: { contains: params.search } },
        { summary: { contains: params.search } },
      ]
    }

    const [memories, total] = await Promise.all([
      prisma.memory.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        include: {
          revisions: { orderBy: { version: 'desc' } },
        },
      }),
      prisma.memory.count({ where }),
    ])

    return { memories, total, page, pageSize }
  }

  /**
   * 获取单条记忆详情（含完整版本链 + 来源 WorkflowRun 摘要）
   */
  static async getMemoryDetail(workspaceId: string, id: string) {
    const memory = await prisma.memory.findUnique({
      where: { id },
      include: {
        revisions: { orderBy: { version: 'desc' } },
        workflowRun: {
          select: {
            runId: true,
            status: true,
            triggerType: true,
            startedAt: true,
            completedAt: true,
          },
        },
      },
    })

    if (!memory) return null
    if (memory.workspaceId !== workspaceId) throw new Error("Unauthorized workspace access")

    return memory
  }

  // ============================================================
  // 子任务3 修复（v3.43.00-dev）：Skill 自学习触发点升级为 LearnedSkillDraft 表
  // ============================================================

  /**
   * 记录一次 Skill 自学习触发（子任务3 升级版）。
   *
   * 用途：当 skill-executor.ts 检测到置信度不足 / 失败信号 / 高频触发时，
   *       调用此方法生成一份 LearnedSkillDraft 等待用户审批。
   *
   * 实现策略（升级后）：
   * - 写入 LearnedSkillDraft 表（Prisma 模型已就绪），status='pending_review'
   * - 同时创建关联的 ApprovalCheckpoint（acp- 前缀），复用现有审批体系
   * - 写审计日志 skill.draft.trigger + approval.requested
   * - 返回 skillDraftId（前缀 sld-）
   *
   * 与 SkillDraft 契约对齐（packages/event-contracts/src/skill-draft.ts v0.1.0）：
   *   - skillDraftId ↔ SkillDraft.draftId
   *   - draftContent ↔ SkillDraft.proposedContent
   *   - status: pending_review ↔ SkillDraft.status: draft
   *
   * 治理依据：
   *   - AGENTS.md §3.1.1：能力注册必须可装载、可停用、可升级、可回滚
   *   - AGENTS.md §4.2：SkillBinding 是可进化对象，但须经审批
   *   - AGENTS.md §6.5：审批检查点生命周期与 AuditLog 强关联
   *
   * @returns 生成后的 skillDraftId（前缀 sld-）
   */
  static async recordSkillDraftTrigger(input: {
    workspaceId: string
    sourceSkillId: string
    trigger: string
    proposedContent: string
    rationale: string
    proposedBy?: "user" | "agent" | "system"
    actor?: string
    /** 触发此 draft 的工作流运行 ID（用于追溯调用链） */
    sourceWorkflowRunId?: string
    /** 可选：自定义 approvalCheckpointId（默认自动生成 acp- 前缀） */
    approvalCheckpointId?: string
  }): Promise<string> {
    const {
      workspaceId,
      sourceSkillId,
      trigger,
      proposedContent,
      rationale,
      proposedBy = "agent",
      actor = "system",
      sourceWorkflowRunId,
      approvalCheckpointId,
    } = input

    // 子任务3 修复：写 LearnedSkillDraft 表（不再写 Memory 表）
    const skillDraftId = `sld-${crypto.randomUUID()}`
    const resolvedAcpId = approvalCheckpointId ?? `acp-${crypto.randomUUID()}`

    // 1. 创建关联的 ApprovalCheckpoint（复用现有审批体系，§6.5）
    //    此处仅创建 checkpoint 记录，approve/reject 由独立 API 处理
    //    使用 resolvedAcpId 作为 checkpointId，确保 LearnedSkillDraft.approvalCheckpointId
    //    与 ApprovalCheckpoint.checkpointId 一致（避免两表 ID 不匹配）
    try {
      const { createApprovalCheckpoint } = await import("@/lib/server/approval")
      await createApprovalCheckpoint({
        checkpointId: resolvedAcpId, // 传入自定义 ID，确保两表一致
        workspaceId,
        taskId: null,
        workflowRunId: sourceWorkflowRunId ?? null,
        proposalId: null,
        triggerReason: ApprovalTriggerReason.SKILL_DRAFT_REVIEW,
        riskLevel: "medium",
        automationLevel: "L2", // 自学习产物默认 L2，需人工审批
        actionSummary: `Skill 自学习草稿审批：${trigger.slice(0, 60)}`,
        inputSnapshot: {
          skillDraftId,
          sourceSkillId,
          trigger,
          rationale,
          proposedBy,
        },
        policySnapshotVersion: SKILL_DRAFT_VERSION,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 天有效期
        creator: actor,
      } as any, {
        writeAuditLog: async (auditInput) => {
          await writeAuditLog(auditInput)
        },
      })
    } catch (err) {
      // ApprovalCheckpoint 创建失败不阻断 draft 生成，但记录 warning
      logger.warn("[MemoryService] LearnedSkillDraft 关联 ApprovalCheckpoint 创建失败，draft 将以无审批点状态创建", {
        service: 'memory-service',
        workspaceId,
        skillDraftId,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // 2. 写 LearnedSkillDraft 表
    const draft = await prisma.learnedSkillDraft.create({
      data: {
        skillDraftId,
        workspaceId,
        sourceWorkflowRunId: sourceWorkflowRunId ?? null,
        sourceSkillId,
        proposedBy: proposedBy as "user" | "agent" | "system",
        trigger,
        draftContent: proposedContent,
        rationale,
        status: "pending_review",
        approvalCheckpointId: resolvedAcpId,
      },
      select: { skillDraftId: true, id: true },
    })

    // 3. 写审计日志（skill.draft.trigger）
    await writeAuditLog({
      actor,
      action: "skill.draft.trigger",
      targetType: "learned_skill_draft",
      targetId: draft.skillDraftId,
      detail: `${trigger} | ${rationale.slice(0, 80)}`,
      riskLevel: "medium",
      workspaceId,
      workflowRunId: sourceWorkflowRunId,
    }).catch((err: unknown) => {
      logger.warn("[MemoryService] Failed to write audit log for LearnedSkillDraft", {
        service: 'memory-service',
        workspaceId,
        skillDraftId: draft.skillDraftId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return draft.skillDraftId
  }
}
