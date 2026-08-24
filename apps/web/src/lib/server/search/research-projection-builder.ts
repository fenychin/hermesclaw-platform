/**
 * Research Projection Builder — 研究上下文投影构建器（SEARCH-V3-#C7）
 *
 * 三域归属：apps/web 集成层（读取 OpenClaw 执行回执 + 证据 → 构建 Hermes 消费的投影）
 *
 * 职责：
 * - 从 SearchActionReceipt + SearchEvidenceRecord + SearchTask 构建 ResearchContextProjection
 * - 受严格限制的证据上下文：每个 excerpt ≤ MAX_EXCERPT_CHARS
 * - 不暴露 cookie / Authorization / 代理地址 / 完整页面 HTML
 * - 区分 page-content 与 indexed-snippet，便于 LLM 引用时区分
 *
 * 契约：packages/event-contracts/src/research-projection.ts
 *
 * 相关契约：AGENTS.md §3.2 Execution Truth Source、SEARCH-V3-#C7 受控证据上下文
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import type {
  ResearchContextProjection,
  EvidenceContextItem,
  EngineAttemptProjection,
  BudgetProjection,
} from "@orrix/agent-os/event-contracts"

// ─── 常量 ────────────────────────────────────────────────────────────────

/** 单条 excerpt 最大字符数（默认 ≤ 1000 字符） */
const MAX_EXCERPT_CHARS = 1000

/** 一次 projection 最多返回的证据条目数 */
const MAX_EVIDENCE_ITEMS = 10

/** 一次 projection 最多返回的引擎尝试记录数 */
const MAX_ENGINE_ATTEMPTS = 6

// ─── 类型 ────────────────────────────────────────────────────────────────

export interface BuildProjectionInput {
  /** SearchTask.taskId（业务 ID） */
  taskId: string
  /** workspace ID（RBAC 隔离） */
  workspaceId: string
  /** workflowRunId（可选，用于关联 WorkflowRun） */
  workflowRunId?: string
  /** traceId（可选，用于审计链追溯） */
  traceId?: string
}

export interface BuildProjectionResult {
  /** 投影对象（null 表示构建失败或无数据） */
  projection: ResearchContextProjection | null
  /** 错误信息（如有） */
  error?: string
}

// ─── 主入口 ──────────────────────────────────────────────────────────────

/**
 * 从已完成的 SearchTask + Receipts + Evidence 构建 ResearchContextProjection。
 *
 * 流程：
 * 1. 查询 SearchTask（含 riskLevel / approvalStatus / executionStatus）
 * 2. 查询 SearchActionReceipt[]（构建 engineAttempts）
 * 3. 查询 SearchEvidenceRecord（构建 evidence 数组）
 * 4. 应用 excerpt 上限 + 去重 + 排序
 * 5. 组装 ResearchContextProjection
 *
 * 失败时返回 { projection: null, error }，不抛出异常。
 */
export async function buildResearchProjection(
  input: BuildProjectionInput,
): Promise<BuildProjectionResult> {
  const { taskId, workspaceId } = input

  try {
    // ── 1. 查询 SearchTask ───────────────────────────────────────
    const task = await prisma.searchTask.findFirst({
      where: { taskId, workspaceId },
      select: {
        id: true,
        taskId: true,
        workflowRunId: true,
        traceId: true,
        riskLevel: true,
        approvalStatus: true,
        executionStatus: true,
        engineType: true,
        lastFailureReason: true,
      },
    })

    if (!task) {
      return { projection: null, error: "SearchTask not found" }
    }

    // ── 2. 查询 SearchActionReceipt[] ────────────────────────────
    const receipts = await prisma.searchActionReceipt.findMany({
      where: { searchTaskId: task.id, workspaceId },
      orderBy: { executedAt: "asc" },
      take: MAX_ENGINE_ATTEMPTS,
      select: {
        engineId: true,
        engineType: true,
        outcome: true,
        durationMs: true,
        failureReason: true,
        cacheHit: true,
        accessMode: true,
        attempt: true,
      },
    })

    const engineAttempts: EngineAttemptProjection[] = receipts.map((r) => ({
      engineId: r.engineId ?? r.engineType ?? "unknown",
      outcome: (r.outcome === "success" ? "success" : "failure") as "success" | "failure",
      durationMs: r.durationMs ?? 0,
      failureReason: r.failureReason ?? undefined,
      cacheHit: r.cacheHit ?? false,
    }))

    // ── 3. 查询 SearchEvidenceRecord ─────────────────────────────
    const evidence = await prisma.searchEvidenceRecord.findFirst({
      where: { searchTaskId: task.id, workspaceId },
      select: {
        sourceUrls: true,
        resultSnippets: true,
        generatedAt: true,
      },
    })

    const evidenceItems: EvidenceContextItem[] = []
    if (evidence) {
      const sourceUrls: string[] = safeJsonArray(evidence.sourceUrls)
      const snippets: Array<{
        url?: string
        title?: string
        snippet?: string
        sourceKind?: string
        accessMode?: string
        relevanceScore?: number
        capturedAt?: string
      }> = safeJsonArray(evidence.resultSnippets)

      const seenUrls = new Set<string>()
      const generatedAt = evidence.generatedAt ?? new Date()

      for (const s of snippets) {
        if (evidenceItems.length >= MAX_EVIDENCE_ITEMS) break

        const url = s.url ?? ""
        if (!url || seenUrls.has(url)) continue
        seenUrls.add(url)

        const excerptRaw = s.snippet ?? ""
        const excerpt = excerptRaw.slice(0, MAX_EXCERPT_CHARS)

        evidenceItems.push({
          evidenceId: `ev-${evidenceItems.length + 1}`,
          url,
          title: s.title ?? "(无标题)",
          sourceKind: (s.sourceKind ?? "indexed-snippet") as EvidenceContextItem["sourceKind"],
          accessMode: (s.accessMode ?? "indexed-snippet") as EvidenceContextItem["accessMode"],
          excerpt,
          relevanceScore: typeof s.relevanceScore === "number"
            ? Math.max(0, Math.min(1, s.relevanceScore))
            : 0.5,
          capturedAt: s.capturedAt ?? generatedAt.toISOString(),
        })
      }

      // 若 snippets 为空但 sourceUrls 非空，用 URL 作为最小证据
      if (evidenceItems.length === 0 && sourceUrls.length > 0) {
        for (const url of sourceUrls.slice(0, MAX_EVIDENCE_ITEMS)) {
          evidenceItems.push({
            evidenceId: `ev-${evidenceItems.length + 1}`,
            url,
            title: "(无标题)",
            sourceKind: "indexed-snippet",
            accessMode: "indexed-snippet",
            excerpt: "(无摘要，仅索引到 URL)",
            relevanceScore: 0.3,
            capturedAt: (evidence.generatedAt ?? new Date()).toISOString(),
          })
        }
      }
    }

    // ── 4. 构建预算投影（基于 receipts 估算） ────────────────────
    const connectorCalls = receipts.filter((r) => !r.cacheHit).length
    const cacheHits = receipts.filter((r) => r.cacheHit).length
    const budget: BudgetProjection = {
      plannedTokens: 0, // 实际 plannedTokens 在 DeepResearchResult 中，此处不可得
      actualTokens: 0, // 同上
      connectorCalls,
      cacheHits,
    }

    // ── 5. 推断最终状态 ──────────────────────────────────────────
    const status: ResearchContextProjection["status"] = (() => {
      if (task.executionStatus === "succeeded") {
        return evidenceItems.length > 0 ? "success" : "partial"
      }
      if (task.executionStatus === "failed") {
        return "failed"
      }
      if (task.executionStatus === "partial") {
        return "partial"
      }
      // 有降级标记时
      const hasDegradedReceipt = receipts.some((r) => r.outcome !== "success")
      return hasDegradedReceipt ? "degraded" : "success"
    })()

    const approvalStatus: ResearchContextProjection["approvalStatus"] = (() => {
      switch (task.approvalStatus) {
        case "approved": return "approved"
        case "pending": return "pending"
        case "rejected": return "rejected"
        case "expired": return "expired"
        default: return "not_required"
      }
    })()

    const riskLevel: ResearchContextProjection["riskLevel"] = (() => {
      switch (task.riskLevel) {
        case "L1_low": return "low"
        case "L2_medium": return "medium"
        case "L3_high": return "high"
        case "L4_critical": return "critical"
        default: return "medium"
      }
    })()

    // ── 6. 组装 ResearchContextProjection ────────────────────────
    const projection: ResearchContextProjection = {
      traceId: task.traceId ?? input.traceId ?? "",
      taskId: task.taskId,
      workflowRunId: task.workflowRunId ?? input.workflowRunId ?? "",
      status,
      engineAttempts,
      evidence: evidenceItems,
      budget,
      approvalStatus,
      riskLevel,
      degradationNote: task.lastFailureReason ?? undefined,
      projectedAt: new Date().toISOString(),
      version: "1.0.0",
    }

    return { projection }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    logger.error("[research-projection-builder] 构建投影失败", { taskId, error: errMsg })
    return { projection: null, error: errMsg }
  }
}

// ─── 受控证据上下文（供对话 LLM 消费）────────────────────────────────────

/**
 * 将 ResearchContextProjection 压缩为对话 LLM 可消费的最小上下文文本。
 *
 * 规则：
 * - 每条 excerpt 已有上限（MAX_EXCERPT_CHARS）
 * - 总条目数 ≤ MAX_EVIDENCE_ITEMS
 * - 区分 page-content 与 indexed-snippet
 * - 不包含 cookie / Authorization / 代理信息
 * - 要求 LLM 引用 URL 时区分来源类型
 */
export function formatEvidenceContextForLlm(projection: ResearchContextProjection): string {
  if (projection.evidence.length === 0) {
    return ""
  }

  const lines: string[] = []
  lines.push(`# 外部证据上下文（traceId: ${projection.traceId}）`)
  lines.push(`状态: ${projection.status} | 引擎尝试: ${projection.engineAttempts.length} | 证据数: ${projection.evidence.length}`)
  if (projection.degradationNote) {
    lines.push(`降级说明: ${projection.degradationNote}`)
  }
  lines.push("")
  lines.push("## 证据列表（请引用 URL 时区分 sourceKind）")

  for (const ev of projection.evidence) {
    const kindLabel = ev.sourceKind === "page-content"
      ? "[已抓取正文]"
      : ev.sourceKind === "official-api"
        ? "[官方API]"
        : ev.sourceKind === "human-captured"
          ? "[人工捕获]"
          : "[索引摘要]"
    lines.push(`### ${ev.evidenceId}. ${kindLabel} ${ev.title}`)
    lines.push(`URL: ${ev.url}`)
    lines.push(`访问模式: ${ev.accessMode} | 相关性: ${ev.relevanceScore.toFixed(2)} | 捕获时间: ${ev.capturedAt}`)
    lines.push(`摘录: ${ev.excerpt}`)
    lines.push("")
  }

  lines.push("## 引用规则")
  lines.push("- 引用 URL 时，请明确标注来源类型（已抓取正文 / 索引摘要 / 官方API）")
  lines.push("- 索引摘要仅包含搜索引擎的 snippet，不代表完整页面内容")
  lines.push("- 不得虚构未列出的 URL")

  return lines.join("\n")
}

// ─── 工具函数 ────────────────────────────────────────────────────────────

function safeJsonArray<T = unknown>(value: string | null | undefined): T[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}
