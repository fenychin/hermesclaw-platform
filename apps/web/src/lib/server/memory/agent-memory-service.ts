/**
 * Agent 通用记忆服务（v3.44.13-dev）
 *
 * 职责：
 *   R1. recallAgentMemory(...)     — 召回相关记忆，供 Agent Runner / Skill 注入 systemPrompt
 *   R2. writeSkillMemory(...)      — Skill / Workflow 完成后把成果沉淀到 Memory 表
 *   R3. recordMemoryFeedback(...)  — 用户「有用/无用」反馈 → confidence 调整 + MemoryAccessLog
 *
 * UIRR 决策表（§16.7 强制）：
 *   L1 Industry Pack    ❌ 不提供记忆能力
 *   L2 Harness 治理对象 ✅ MemoryPolicy 已是治理对象（topK + retrievalStrategy）
 *   L3 OpenClaw 上游    ❌ 不提供记忆
 *   L4 Hermes Agent 上游 ⚠️ hermes mcp serve 暴露 partial_capability
 *   L5 既有 adapter     ✅ MemoryService.searchMemory + MemoryPolicyService + MemoryService.createMemory
 *   结论：完全复用 L5。本文件仅做"适配层"，零新增 schema / 零新 DB 表 / 零新事件总线
 *
 * 设计约束（CLAUDE.md §11.7 / §11.8 实战经验）：
 *   - 失败不阻断主链路（仿 chat-memory-service 的 try/catch 不重抛）
 *   - 写入有去重 / 频率 guard，Skill 写回不会刷爆 Memory 表
 *   - 所有审计落到既有 MemoryAccessLog / AuditLog，不新加列
 *
 * @module apps/web/src/lib/server/memory
 */

import { MemoryService } from "../memory-service"
import { MemoryPolicyService } from "../memory-policy-service"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

// ==============================
// 常量（与 chat-memory-service 保持同源）
// ==============================

/** 注入到 systemPrompt 的记忆上下文最大字符数（防止撑爆 LLM 上下文） */
const MEMORY_CONTEXT_MAX_CHARS = 2000

/** 单条记忆摘要最大字符数 */
const MEMORY_SUMMARY_MAX_CHARS = 200

/** Skill 写回触发间隔（每 N 次成功 run 写一条），防止 Memory 表雪崩 */
const SKILL_WRITE_BACK_INTERVAL = 10

/** Skill 写回最小内容长度（低于此长度视为噪点不入库） */
const SKILL_WRITE_MIN_CONTENT_LENGTH = 50

/** 反馈调整 confidence 的步长 */
const FEEDBACK_USEFUL_FACTOR = 1.1
const FEEDBACK_USELESS_FACTOR = 0.5

/** 连续 N 次 useless 触发自动归档（M12 完整 circuit breaker 之前先做软归档） */
const USELESS_AUTO_ARCHIVE_THRESHOLD = 3

// ==============================
// 类型
// ==============================

export interface RecallAgentMemoryInput {
  workspaceId: string
  /** 检索关键词 / 主题；fallback 为 agentId */
  hint: string
  /** 关联 taskId，用于 MemoryAccessLog 追溯 */
  taskId?: string
  /** 关联 workflowRunId */
  workflowRunId?: string
  /** Agent 标识，用于 sourceStep 标识 */
  agentId?: string
}

export interface RecallAgentMemoryResult {
  memoryContextBlock: string
  memoryRefs: string[]
  hitCount: number
  topK: number
  retrievalStrategy: string
}

export interface WriteSkillMemoryInput {
  workspaceId: string
  /** 来源标识；约定 agent.run / workflow.consolidation / skill.{name} */
  source: string
  /** 记忆层级；Agent 默认 short */
  type?: "short" | "mid" | "long"
  /** 完整内容（全文，可被未来 searchMemory / vector search 命中） */
  content: string
  /** 摘要（≤ 200 字） */
  summary: string
  tags?: string[]
  relatedAgent?: string | null
  relatedProject?: string | null
  taskId?: string
  workflowRunId?: string
  /** 关联项目（如 project memory） */
  projectId?: string | null
}

export interface WriteSkillMemoryResult {
  id: string
  version: number
  type: string
}

export interface RecordMemoryFeedbackInput {
  memoryId: string
  workspaceId: string
  /** true=有用，false=无用 */
  useful: boolean
  /** 操作者标识（user.email 或 agentId） */
  actor: string
  /** 可选原因 */
  reason?: string
}

export interface RecordMemoryFeedbackResult {
  /** 调整后的 confidence */
  newConfidence: number
  /** MemoryAccessLog 写入 ID */
  accessLogId: string
  /** 若本轮触发了自动归档（连续 3 次 useless），附 true */
  archived?: boolean
  /** 调整后的 Memory 状态（active / archived） */
  memoryStatus: string
}

// ==============================
// R1: recallAgentMemory
// ==============================

/**
 * R1：调用 MemoryPolicyService 拿到 topK / retrievalStrategy，
 * 再调 MemoryService.searchMemory（写 MemoryAccessLog）。
 * 失败时返回空 block，不阻断上游 Agent Runner。
 */
export async function recallAgentMemory(
  input: RecallAgentMemoryInput,
): Promise<RecallAgentMemoryResult> {
  const { workspaceId, hint, taskId, workflowRunId, agentId } = input

  // 兼容没有 hint 的退化场景
  const query = (hint || agentId || "").slice(0, 100)
  if (!query) {
    return {
      memoryContextBlock: "",
      memoryRefs: [],
      hitCount: 0,
      topK: 0,
      retrievalStrategy: "unknown",
    }
  }

  let policy: Awaited<ReturnType<typeof MemoryPolicyService.getPolicyWithRevisions>>["policy"]
  try {
    const result = await MemoryPolicyService.getPolicyWithRevisions(workspaceId)
    policy = result.policy
  } catch (err) {
    logger.warn("[agent-memory-service] 读 MemoryPolicy 失败，降级默认 topK=20", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    policy = { topK: 20, retrievalStrategy: "hybrid" } as typeof policy
  }

  const topK = policy.topK
  const retrievalStrategy = policy.retrievalStrategy

  try {
    const searchResult = await MemoryService.searchMemory(workspaceId, query, {
      topK,
      sourceTaskId: taskId,
      sourceStep: `agent.${agentId ?? "unknown"}.recall`,
    })

    const memories = Array.isArray(searchResult)
      ? searchResult
      : ((searchResult as { memories?: unknown[] })?.memories ?? [])

    if (memories.length === 0) {
      return {
        memoryContextBlock: "",
        memoryRefs: [],
        hitCount: 0,
        topK,
        retrievalStrategy,
      }
    }

    const memoryRefs: string[] = []
    const memoryLines: string[] = []
    for (const m of memories as Array<{
      id: string
      summary?: string
      content?: string
      source?: string
    }>) {
      memoryRefs.push(m.id)
      const summary = (m.summary || m.content || "").slice(0, MEMORY_SUMMARY_MAX_CHARS)
      const source = m.source || "未知"
      memoryLines.push(`- [${source}] ${summary}`)
    }

    let memoryContextBlock =
      `\n\n【相关历史记忆 — 以下为过去对话/工作流沉淀的相关参考，可结合上下文判断采纳】\n${memoryLines.join("\n")}`
    if (memoryContextBlock.length > MEMORY_CONTEXT_MAX_CHARS) {
      memoryContextBlock = memoryContextBlock.substring(0, MEMORY_CONTEXT_MAX_CHARS) + "\n…（记忆已截断）"
    }

    logger.info("[agent-memory-service] 记忆召回完成", {
      workspaceId,
      taskId,
      workflowRunId,
      agentId,
      queryExcerpt: query.slice(0, 30),
      topK,
      retrievalStrategy,
      hitCount: memories.length,
    })

    return {
      memoryContextBlock,
      memoryRefs,
      hitCount: memories.length,
      topK,
      retrievalStrategy,
    }
  } catch (err) {
    logger.warn("[agent-memory-service] 记忆召回失败（不阻断主链路）", {
      workspaceId,
      taskId,
      workflowRunId,
      agentId,
      error: err instanceof Error ? err.message : String(err),
    })
    return {
      memoryContextBlock: "",
      memoryRefs: [],
      hitCount: 0,
      topK,
      retrievalStrategy,
    }
  }
}

// ==============================
// R2: writeSkillMemory
// ==============================

// 进程级去重计数器：每 (workspaceId, source) 计数，写满 SKILL_WRITE_BACK_INTERVAL 才落库
const writeBackCounters = new Map<string, number>()

/**
 * R2：Skill / Workflow 完成后写回记忆体。
 * 内部含频率 guard：
 *   - 同一 source 每 SKILL_WRITE_BACK_INTERVAL 次调用才真正落 1 条
 *   - 内容长度 < SKILL_WRITE_MIN_CONTENT_LENGTH 直接跳过
 *   - 失败不阻断（仿 chat 路径）
 *
 * 频率 guard 的目的：防止 A1-A5 agent 每 3s 一次 tick 把 Memory 表刷爆
 * （参 CLAUDE.md §11.3 L2 / §13 第 1 轮 SSE 6→1 减少 83% 压力的思路）
 */
export async function writeSkillMemory(
  input: WriteSkillMemoryInput,
  actor: string,
): Promise<WriteSkillMemoryResult | null> {
  const {
    workspaceId, source, content, summary,
    type = "short",
    tags, relatedAgent, relatedProject,
    taskId, workflowRunId, projectId,
  } = input

  // Guard 1: 内容过短视为噪点
  if (!content || content.length < SKILL_WRITE_MIN_CONTENT_LENGTH) {
    logger.debug("[agent-memory-service] writeSkillMemory 内容过短，跳过", {
      workspaceId,
      source,
      contentLength: content?.length ?? 0,
    })
    return null
  }

  // Guard 2: 进程级频率节流（key = workspaceId + source）
  const rateKey = `${workspaceId}::${source}`
  const prevCount = writeBackCounters.get(rateKey) ?? 0
  const nextCount = prevCount + 1
  writeBackCounters.set(rateKey, nextCount)
  if (nextCount % SKILL_WRITE_BACK_INTERVAL !== 0) {
    logger.debug("[agent-memory-service] writeSkillMemory 未到节流阈值，跳过", {
      workspaceId,
      source,
      skipCount: nextCount,
      threshold: SKILL_WRITE_BACK_INTERVAL,
    })
    return null
  }

  try {
    const memory = await MemoryService.createMemory(
      workspaceId,
      {
        type,
        content,
        summary: summary.slice(0, 500),
        source,
        tags: [
          ...(tags ?? []),
          "auto",
          source,
          taskId ? `task:${taskId.slice(0, 12)}` : "",
          workflowRunId ? `run:${workflowRunId.slice(0, 12)}` : "",
          relatedAgent ? `agent:${relatedAgent}` : "",
        ].filter(Boolean),
        relatedProject: relatedProject ?? null,
        relatedAgent: relatedAgent ?? null,
        projectId: projectId ?? null,
        confidence: 0.7, // auto 写入 confidence 略低于人工 0.8，留给 feedback 调
      },
      actor,
    )

    logger.info("[agent-memory-service] Skill 记忆写回完成", {
      workspaceId,
      taskId,
      workflowRunId,
      source,
      type,
      memoryId: memory.id,
      contentLength: content.length,
    })

    return {
      id: memory.id,
      version: memory.version,
      type: memory.type,
    }
  } catch (err) {
    logger.warn("[agent-memory-service] Skill 记忆写回失败（不阻断）", {
      workspaceId,
      taskId,
      workflowRunId,
      source,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

// ==============================
// R3: recordMemoryFeedback
// ==============================

/**
 * R3：用户对召回结果 / 列表条目点 "有用/无用" 后调用。
 *
 * 行为：
 *   - MemoryAccessLog 写入一条：query="feedback:${memoryId}", sourceStep="user.feedback"
 *   - useful=true  → confidence *= FEEDBACK_USEFUL_FACTOR（封顶 1.0）
 *   - useful=false → confidence *= FEEDBACK_USELESS_FACTOR
 *   - 连续 USELESS_AUTO_ARCHIVE_THRESHOLD 次 false  → status='archived'（软归档）
 *   - mid/long 类型记忆 confidence 变更自动落 KCL (MemoryRevision)
 *
 * 返回 { newConfidence, accessLogId, archived?, memoryStatus }
 * 失败时抛 Error 由上层处理（feedback API 必须明确成功/失败）
 */
export async function recordMemoryFeedback(
  input: RecordMemoryFeedbackInput,
): Promise<RecordMemoryFeedbackResult> {
  const { memoryId, workspaceId, useful, actor, reason } = input

  // 1. 校验记忆存在 + workspace 归属
  const existing = await prisma.memory.findUnique({ where: { id: memoryId } })
  if (!existing) {
    throw new Error("Memory not found")
  }
  if (existing.workspaceId !== workspaceId) {
    throw new Error("Unauthorized workspace access to this memory")
  }

  // 2. 计算新 confidence
  const currentConfidence = existing.confidence
  let newConfidence = useful
    ? Math.min(1.0, currentConfidence * FEEDBACK_USEFUL_FACTOR)
    : Math.max(0.0, currentConfidence * FEEDBACK_USELESS_FACTOR)
  newConfidence = Math.round(newConfidence * 100) / 100

  // 3. 写入 MemoryAccessLog（前置：先记日志后改状态，万一后续事务失败也能留下反馈证据）
  const accessLog = await MemoryService.recordAccess(workspaceId, {
    query: `feedback:${memoryId}`,
    hit: useful,
    recalledCount: useful ? 1 : 0,
    memoryId,
    sourceTaskId: undefined,
    sourceStep: "user.feedback",
  })

  // 4. 查最近 N 条 useless 反馈，判定是否触发自动归档
  let shouldArchive = false
  if (!useful) {
    const recentUseless = await prisma.memoryAccessLog.findMany({
      where: {
        workspaceId,
        memoryId,
        sourceStep: "user.feedback",
        hit: false,
      },
      orderBy: { createdAt: "desc" },
      take: USELESS_AUTO_ARCHIVE_THRESHOLD,
    })
    shouldArchive = recentUseless.length >= USELESS_AUTO_ARCHIVE_THRESHOLD
  }

  const nextStatus = shouldArchive ? "archived" : existing.status

  // 5. 通过 updateMemory 改 confidence + 可能归档（同事务触发 MemoryRevision KCL）
  await MemoryService.updateMemory(
    workspaceId,
    memoryId,
    {
      confidence: newConfidence,
      reason: reason ?? (useful ? "用户反馈：有用" : "用户反馈：无用") +
        (shouldArchive ? "（连续 3 次无用，自动归档）" : ""),
    },
    actor,
  )

  // 6. 归档状态变更（updateMemory 不动 status，单独 update）
  if (shouldArchive && existing.status !== "archived") {
    await prisma.memory.update({
      where: { id: memoryId },
      data: { status: "archived" },
    })
  }

  logger.info("[agent-memory-service] 反馈已记录", {
    workspaceId,
    memoryId,
    actor,
    useful,
    oldConfidence: currentConfidence,
    newConfidence,
    shouldArchive,
  })

  return {
    newConfidence,
    accessLogId: accessLog.id,
    archived: shouldArchive,
    memoryStatus: nextStatus,
  }
}
