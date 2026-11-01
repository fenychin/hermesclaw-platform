/**
 * Chat 记忆服务（C2+C3 — v3.44.09-dev）
 *
 * 职责：
 *   C2. 推理前执行 MemoryPolicy.topK 检索，注入 systemPrompt —— Chat 有记忆
 *   C3. 推理后执行记忆写入（Memory 表 + MemoryRevision）—— 记忆持续积累
 *
 * UIRR 决策表（§12.7 强制）：
 *   L1 Industry Pack    ❌ 不提供记忆能力
 *   L2 Harness 治理对象 ✅ MemoryPolicy 已是治理对象（topK + retrievalStrategy）
 *   L3 OpenClaw 上游    ❌ 不提供记忆
 *   L4 Hermes Agent 上游 ⚠️ hermes mcp serve 不暴露 memory 读写（partial_capability）
 *   L5 既有 adapter     ✅ MemoryService.searchMemory + MemoryPolicyService.getPolicyWithRevisions
 *   结论：完全复用 L5，降级 hermes.memory partial_capability 到 hermes.kernel.memory
 *
 * 设计约束：
 *   - 失败不阻断 chat 主链路（记忆是增强，不是必需）
 *   - 检索结果注入 systemPrompt 末尾（LLM 可见，用户不可见）
 *   - 写入 type=short（会话级记忆），source=chat
 *
 * @module apps/web
 */

import { MemoryService } from "@/lib/server/memory-service"
import { MemoryPolicyService } from "@/lib/server/memory-policy-service"
import { logger } from "@/lib/logger"
// P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 E）：记忆检索入口接入熔断器
import { assertContextInjectionAllowed } from "@/lib/server/context-security/emergency-circuit-breaker"

// ==============================
// 类型
// ==============================

export interface RetrieveMemoryContextInput {
  workspaceId: string
  /** 用户当前消息（用于检索关键词） */
  userMessage: string
  /** 关联的 taskId（用于 MemoryAccessLog 追溯） */
  taskId: string
  /** 关联的 cognitiveSessionId（用于记忆引用绑定） */
  cognitiveSessionId?: string
  /**
   * 是否追加「最近记忆」底座（默认 false，保持既有调用方行为不变）。
   *
   * 背景：searchMemory 为关键词 contains 匹配，用户仅发「继续」「你好」时命中为空，
   *       模型便「看不见最近沉淀」。开启后按 createdAt 倒序补最近 N 条 workspace 记忆。
   *
   * P0 安全边界：Web 端 chat-route-service 仍不注入（显式丢弃 memoryContextBlock）；
   *       IM 渠道为实现「远程/本地同一大脑」显式开启，且调用方必须对最终记忆块做
   *       RESTRICTED 值 Fail-Closed 屏（命中即回退零记忆上下文）。
   */
  includeRecent?: boolean
  /** includeRecent=true 时的最近记忆条数（默认 6，钳制到 1-20） */
  recentLimit?: number
  /**
   * P0-4 项目隔离（2026-10-29 审查修复）：项目空间会话传入 projectId 后，
   * 检索结果仅保留「本项目记忆 + workspace 公共记忆（projectId=null）」，
   * 堵住跨项目串线（B 项目群聊召回 A 项目客户记忆）的幻觉源头。
   * 不传时保持既有 workspace 级行为（IM 渠道等调用方不受影响）。
   */
  projectId?: string
}

export interface RetrieveMemoryContextResult {
  /** 注入到 systemPrompt 的记忆上下文文本（空字符串表示无记忆命中） */
  memoryContextBlock: string
  /** 命中的记忆条目数 */
  hitCount: number
  /** 使用的 topK 值（来自 MemoryPolicy） */
  topK: number
  /** 使用的检索策略（来自 MemoryPolicy） */
  retrievalStrategy: string
  /** 记忆引用 ID 列表（用于回填 HermesCognitiveSession.memoryRefs） */
  memoryRefs: string[]
}

export interface WriteChatMemoryInput {
  workspaceId: string
  /** 用户消息 */
  userMessage: string
  /** LLM 响应内容 */
  assistantResponse: string
  /** 关联的 taskId */
  taskId: string
  /** 关联的 cognitiveSessionId */
  cognitiveSessionId?: string
  /** 操作者 */
  actor: string
}

/** searchMemory 返回条目的最小读取形状（下游仅消费 id/summary/content/source；P0-4 增加 projectId 供项目隔离过滤） */
interface SearchMemoryEntry {
  id: string
  summary?: string | null
  content?: string | null
  source?: string | null
  projectId?: string | null
}

// ==============================
// 常量
// ==============================

/** 记忆上下文注入的最大字符数（防止 systemPrompt 过长） */
const MEMORY_CONTEXT_MAX_CHARS = 2000

/** 单条记忆摘要的最大字符数 */
const MEMORY_SUMMARY_MAX_CHARS = 200

/** 「最近记忆」兜底默认条数（includeRecent=true 且未显式指定 recentLimit 时） */
const RECENT_MEMORY_DEFAULT_LIMIT = 6

/** 「最近记忆」兜底条数上限（防止 systemPrompt 过长） */
const RECENT_MEMORY_MAX_LIMIT = 20

/**
 * 「最近记忆」兜底的单一 source 配额（按 effectiveLimit/3 计算，下限 1）。
 * 背景：agent.run 存量 4w+ 条高频执行摘要（WorkflowRun 心跳级噪音）会刷屏最近列表，
 * 把有限名额淹没；配额强制来源多样性，让 chat / system / project.create 等高信号记录可见。
 */
const RECENT_PER_SOURCE_DIVISOR = 3

// ==============================
// C2: 推理前检索记忆
// ==============================

/**
 * C2：推理前执行 MemoryPolicy.topK 检索，返回注入 systemPrompt 的记忆上下文
 *
 * 复用链路：
 *   MemoryPolicyService.getPolicyWithRevisions → 拿 topK + retrievalStrategy
 *   MemoryService.searchMemory → 按 topK 检索
 *
 * 失败不阻断：任何异常返回空 memoryContextBlock
 */
export async function retrieveMemoryContext(
  input: RetrieveMemoryContextInput,
): Promise<RetrieveMemoryContextResult> {
  const { workspaceId, userMessage, taskId, includeRecent, recentLimit, projectId } = input

  // ─── P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 E） ───
  // 记忆检索入口接入熔断器：熔断器 tripped 时直接返回空结果（Fail-Closed）。
  // 不抛异常 — 调用方（route.ts）已显式丢弃 memoryContextBlock，此处仅需保证不执行检索。
  try {
    assertContextInjectionAllowed("chat-memory.retrieveMemoryContext");
  } catch {
    return {
      memoryContextBlock: "",
      hitCount: 0,
      topK: 0,
      retrievalStrategy: "circuit-breaker-tripped",
      memoryRefs: [],
    };
  }

  try {
    // 1. 拿 MemoryPolicy（含 topK）
    const { policy } = await MemoryPolicyService.getPolicyWithRevisions(workspaceId)
    const topK = policy.topK
    const retrievalStrategy = policy.retrievalStrategy

    // 2. 提取检索关键词（取用户消息前 100 字符作为 query）
    const query = userMessage.substring(0, 100)

    // 3. 调用 MemoryService.searchMemory（复用 L5 既有 adapter）
    const searchResult = await MemoryService.searchMemory(workspaceId, query, {
      topK,
      sourceTaskId: taskId,
      sourceStep: "chat.memory.recall",
    })

    // 兼容两种返回形态：Memory[] 数组，或历史形态 { memories: [...] } 对象。
    // 先经 unknown 中转再逐级守卫，避免 Array.isArray / in 组合使对象类型塌缩为 never。
    const searchResultRaw: unknown = searchResult
    let memories: SearchMemoryEntry[] = []
    if (Array.isArray(searchResultRaw)) {
      memories = searchResultRaw
    } else if (
      searchResultRaw !== null &&
      typeof searchResultRaw === "object" &&
      "memories" in searchResultRaw &&
      Array.isArray(searchResultRaw.memories)
    ) {
      memories = searchResultRaw.memories
    }
    // 4. 最近记忆兜底（「同一大脑」跨渠道续接）：关键词命中无法回答「最近发生了什么」，
    //    includeRecent 时按 createdAt 倒序补最近 N 条 workspace 记忆，与关键词命中合并去重。
    //    仍受同一 workspace 硬边界约束；最终记忆块由调用方做 RESTRICTED 值 Fail-Closed 屏。
    //
    //    信噪比治理：agent.run 存量 4w+ 条高频执行摘要（WorkflowRun 心跳）会刷屏时间倒序列表，
    //    导致 chat/system 等高信号记录被挤出「最近 N 条」，模型合理地将其当噪音忽略。
    //    策略：过量拉取候选（×3）→ 按单一 source 配额（limit/3，下限 1） diversity 选取
    //    → 名额不满时用剩余候选（不限来源）二次补齐。关键词命中路径不受配额影响。
    let recentMemories: SearchMemoryEntry[] = []
    if (includeRecent) {
      const rawLimit = recentLimit ?? RECENT_MEMORY_DEFAULT_LIMIT
      const effectiveLimit =
        Number.isFinite(rawLimit) && rawLimit >= 1
          ? Math.min(Math.floor(rawLimit), RECENT_MEMORY_MAX_LIMIT)
          : RECENT_MEMORY_DEFAULT_LIMIT
      try {
        const candidates = await MemoryService.listRecentMemory(
          workspaceId,
          Math.min(effectiveLimit * RECENT_PER_SOURCE_DIVISOR, RECENT_MEMORY_MAX_LIMIT * RECENT_PER_SOURCE_DIVISOR)
        )
        const perSourceQuota = Math.max(1, Math.floor(effectiveLimit / RECENT_PER_SOURCE_DIVISOR))
        const quotaCount = new Map<string, number>()
        const selected: SearchMemoryEntry[] = []
        const deferred: SearchMemoryEntry[] = []
        for (const m of candidates) {
          if (!m?.id) continue
          const src = m.source || "未知"
          const used = quotaCount.get(src) ?? 0
          if (used < perSourceQuota) {
            quotaCount.set(src, used + 1)
            selected.push(m)
          } else {
            deferred.push(m)
          }
          if (selected.length >= effectiveLimit) break
        }
        // 二次补齐：配额导致名额不满时，放宽来源限制按时间倒序补齐
        for (const m of deferred) {
          if (selected.length >= effectiveLimit) break
          if (selected.some((s) => s.id === m.id)) continue
          selected.push(m)
        }
        recentMemories = selected.slice(0, effectiveLimit)
      } catch (recentErr) {
        logger.warn("[chat-memory-service] 最近记忆检索失败（不阻断主链路）", {
          workspaceId,
          taskId,
          error: recentErr instanceof Error ? recentErr.message : String(recentErr),
        })
      }
    }

    // 关键词命中优先，其后按时间倒序补最近记忆；按 id 去重
    const merged: SearchMemoryEntry[] = []
    const seenMemoryIds = new Set<string>()
    for (const m of [...memories, ...recentMemories]) {
      if (!m?.id || seenMemoryIds.has(m.id)) continue
      seenMemoryIds.add(m.id)
      merged.push(m)
    }

    // P0-4 项目隔离：仅保留本项目记忆 + workspace 公共记忆（projectId=null），其余丢弃
    let projectScopedCount = 0
    if (projectId) {
      const scoped = merged.filter((m) => {
        const ownerProject = (m.projectId ?? null) as string | null
        return ownerProject === null || ownerProject === projectId
      })
      projectScopedCount = merged.length - scoped.length
      merged.length = 0
      merged.push(...scoped)
    }

    if (merged.length === 0) {
      return {
        memoryContextBlock: "",
        hitCount: 0,
        topK,
        retrievalStrategy,
        memoryRefs: [],
      }
    }

    // 5. 格式化记忆上下文（注入 systemPrompt）
    const memoryRefs: string[] = []
    const memoryLines: string[] = []

    for (const m of merged) {
      memoryRefs.push(m.id)
      const summary = (m.summary || m.content || "").substring(0, MEMORY_SUMMARY_MAX_CHARS)
      const source = m.source || "未知"
      memoryLines.push(`- [${source}] ${summary}`)
    }

    let memoryContextBlock = `\n\n【相关记忆上下文 — 以下为历史对话/知识库中的相关记忆，可作为参考但非绝对事实】\n${memoryLines.join("\n")}`
    // 来源图例：帮助模型理解 [agent.run] 等系统来源的含义，避免把系统活动记录
    // 误读为「对话历史以外不可见」，或因条目简短而整体当作噪音忽略。
    memoryContextBlock += `\n（来源说明：[agent.run]=平台内任务/工作流执行记录，[chat]=历史对话沉淀，[system]=系统事件，[project.create]=项目创建记录。当用户询问「最近做了什么/项目进展」时，请优先基于以上记录作答。）`

    // 截断防止 systemPrompt 过长
    if (memoryContextBlock.length > MEMORY_CONTEXT_MAX_CHARS) {
      memoryContextBlock = memoryContextBlock.substring(0, MEMORY_CONTEXT_MAX_CHARS) + "\n…（记忆已截断）"
    }

    logger.info("[chat-memory-service] 记忆检索完成", {
      workspaceId,
      taskId,
      queryExcerpt: query.substring(0, 30),
      topK,
      hitCount: merged.length,
      recentHitCount: recentMemories.length,
      retrievalStrategy,
      ...(projectId ? { projectId, crossProjectFiltered: projectScopedCount } : {}),
    })

    return {
      memoryContextBlock,
      hitCount: merged.length,
      topK,
      retrievalStrategy,
      memoryRefs,
    }
  } catch (err) {
    logger.warn("[chat-memory-service] 记忆检索失败（不阻断 chat 主链路）", {
      workspaceId,
      taskId,
      error: err instanceof Error ? err.message : String(err),
    })

    return {
      memoryContextBlock: "",
      hitCount: 0,
      topK: 0,
      retrievalStrategy: "unknown",
      memoryRefs: [],
    }
  }
}

// ==============================
// C3: 推理后写入记忆
// ==============================

/**
 * C3：推理后执行记忆写入（Memory 表 + MemoryRevision）
 *
 * 复用链路：
 *   MemoryService.createMemory → 原子写入 Memory + MemoryRevision 初始快照
 *
 * 写入策略：
 *   - type=short（会话级记忆，TTL 由 MemoryPolicy.shortTermTtl 控制）
 *   - source=chat
 *   - content=用户消息 + LLM 响应摘要
 *   - summary=LLM 响应前 200 字符
 *
 * 失败不阻断：任何异常仅记日志
 */
export async function writeChatMemory(input: WriteChatMemoryInput): Promise<void> {
  const { workspaceId, userMessage, assistantResponse, taskId, cognitiveSessionId, actor } = input

  try {
    // 构造记忆内容
    const userExcerpt = userMessage.substring(0, 500)
    const assistantExcerpt = assistantResponse.substring(0, 1000)
    const content = `用户: ${userExcerpt}\n\n助手: ${assistantExcerpt}`
    const summary = assistantResponse.substring(0, 200)

    // 调用 MemoryService.createMemory（复用 L5 既有 adapter）
    const memory = await MemoryService.createMemory(
      workspaceId,
      {
        type: "short",
        content,
        summary,
        source: "chat",
        tags: ["chat", "conversation", cognitiveSessionId ? `cog:${cognitiveSessionId}` : ""].filter(Boolean),
        projectId: null,
        proposalId: null,
      },
      actor,
    )

    logger.info("[chat-memory-service] 记忆写入完成", {
      workspaceId,
      taskId,
      cognitiveSessionId,
      memoryId: memory.id,
      contentLength: content.length,
    })
  } catch (err) {
    logger.warn("[chat-memory-service] 记忆写入失败（不阻断 chat 主链路）", {
      workspaceId,
      taskId,
      cognitiveSessionId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ==============================
// 辅助：回填 memoryRefs 到 HermesCognitiveSession
// ==============================

/**
 * 将检索到的 memoryRefs 回填到 HermesCognitiveSession.memoryRefs
 *
 * 失败不阻断：仅记日志
 */
export async function backfillMemoryRefs(
  cognitiveSessionId: string,
  memoryRefs: string[],
): Promise<void> {
  if (!cognitiveSessionId || memoryRefs.length === 0) return

  try {
    const { prisma } = await import("@/lib/prisma")
    await prisma.hermesCognitiveSession.update({
      where: { cognitiveSessionId },
      data: {
        memoryRefs: memoryRefs,
      },
    })
  } catch (err) {
    logger.warn("[chat-memory-service] memoryRefs 回填失败（不阻断）", {
      cognitiveSessionId,
      memoryRefsCount: memoryRefs.length,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
