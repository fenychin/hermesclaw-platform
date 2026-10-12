/**
 * Chat Search Bridge — 聊天联网搜索统一桥接（SEARCH-V3-#C1）
 *
 * 三域归属：apps/web 集成层
 * - Hermes 决策：SearchIntentRouter + SearchPolicy + buildSearchTaskEnvelope
 * - OpenClaw 执行：executeSearchTask（URL 抓取 L0→L1→L2→L3）/ multiSearch（搜索）/ executeDeepResearch（深度研究）
 * - 治理闭环：SearchTask + TaskEnvelope + WorkflowRun + AuditLog + SearchActionReceipt + SearchEvidenceRecord
 *
 * 核心修复：
 * - 旧路径：chat → runConnectorCall → executeChatConnectorAction（绕过 SearchTask 闭环）
 * - 新路径：chat → chat-search-bridge → SearchTaskEnvelope → executeSearchTask/multiSearch/executeDeepResearch
 *          → SearchActionReceipt + SearchEvidencePack → 格式化文本注入 chat
 *
 * Feature flag：SEARCH_CHAT_SEARCHTASK_ENABLED=true 时启用新路径，否则回退到旧路径。
 *
 * 相关契约：AGENTS.md §3.1 SearchTaskEnvelope、§3.2 Execution Truth Source、
 *          §6.2 审计必备、SEARCH-V3-#C1 统一聊天联网入口
 */
import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import {
  createSearchIntentRouter,
  createSearchPolicy,
  buildSearchTaskEnvelope,
  type SearchFrontendPrimary,
} from "@orrix/agent-os/kernel"
import { executeSearchTask } from "@/lib/server/search/execute-search-task"
import { multiSearch, formatMultiSearchResult, type MultiSearchResult } from "@/lib/server/search/multi-search-engine"
import { executeDeepResearch, type DeepResearchResult } from "@/lib/server/search/deep-research-engine"
import { createSocialConnector } from "@/lib/server/search/social-connector"
import { detectTemporalQuery } from "@/lib/server/search/temporal-query-detector"
import {
  lookupSearchQueryCache,
  writeSearchQueryCache,
  lookupUrlFetchCache,
  writeUrlFetchCache,
  dedupSearchResults,
  generateUrlCacheKey,
} from "@/lib/server/search/search-cache"
import type { WorkspaceContext } from "@/lib/workspace"
import type { Prisma } from "@/generated/prisma-v3/client"

// ─── Feature flag ────────────────────────────────────────────────────────

/** Feature flag：是否启用 chat → SearchTask 桥接路径 */
export function isChatSearchTaskEnabled(): boolean {
  return process.env.SEARCH_CHAT_SEARCHTASK_ENABLED === "true"
}

// ─── 类型定义 ────────────────────────────────────────────────────────────

export interface ChatSearchBridgeInput {
  /** 用户原始消息内容 */
  content: string
  /** workspace ID */
  workspaceId: string
  /** 行业 ID */
  industryId?: string | null
  /** 前端一级 mode */
  frontendPrimary?: string
  /** WorkspaceContext（用于 SearchPolicy workspaceAutomationLevel 注入） */
  ctx: WorkspaceContext
  /** 可选的已有 taskId（若 chat 已创建 TaskEnvelope） */
  taskId?: string
  /** 可选的已有 workflowRunId */
  workflowRunId?: string
  /** 可选的 actor */
  actor?: string
}

export interface ChatSearchBridgeResult {
  /** 注入到用户消息的文本 */
  userText: string
  /** 注入到 system prompt 的完整上下文（深度研究合成） */
  systemContext?: string
  /** SearchTask taskId（用于前端 trace 关联） */
  taskId?: string
  /** traceId（用于审计链追溯） */
  traceId?: string
}

// ─── 常量 ────────────────────────────────────────────────────────────────

const CHAT_SEARCH_POLICY_VERSION = "chat-search-v3-v1"
const DEEP_RESEARCH_RE = /深度研究|深入研究|全面分析|深度调研|详细调研|全面调研|调研一下|研究一下/
const NORMAL_SEARCH_RE = /搜索|查一下|查找|最新消息|时事|关税率|汇率|实时|报价|行情|运费|政策|制裁|禁令|反倾销|反补贴|search|look\s*up|find|latest|news|rate|price|tariff/i

// ─── 主入口 ──────────────────────────────────────────────────────────────

/**
 * 聊天联网搜索统一桥接入口。
 *
 * 流程：
 * 1. Hermes 意图路由 → SearchPolicy → SearchTaskEnvelope
 * 2. 创建 SearchTask + TaskEnvelope + WorkflowRun + AuditLog
 * 3. 根据意图类型同步执行：
 *    - direct_url_fetch → executeSearchTask（BrowserRuntime L0→L1→L2→L3）
 *    - 搜索查询 → multiSearch（6 引擎聚合）
 *    - 深度研究 → executeDeepResearch（Tavily + LLM）
 * 4. 创建 SearchActionReceipt + SearchEvidenceRecord
 * 5. 更新 SearchTask 终态
 * 6. 返回格式化文本
 */
export async function bridgeChatSearch(
  input: ChatSearchBridgeInput,
): Promise<ChatSearchBridgeResult> {
  const { content, workspaceId, industryId, frontendPrimary, ctx, workflowRunId: inputRunId } = input
  const traceId = `trace-${crypto.randomUUID()}`
  // I2 修复：search taskId 前缀统一为 `task-`，与 task-dispatch-service / agent-wizard / workflow-run-starter 对齐
  // 历史 taskId 以 `search-` 开头，新 taskId 以 `task-` 开头（无前缀迁移，按时间切分）
  const taskId = `task-${crypto.randomUUID()}`
  const workflowRunId = inputRunId ?? `wf-run-${crypto.randomUUID()}`
  const idempotencyKey = `idem-bridge-${crypto.randomUUID()}`

  // ── 1. Hermes 意图路由 + 策略 ──────────────────────────────────
  const fp: SearchFrontendPrimary = (frontendPrimary as SearchFrontendPrimary) ?? "search"
  const router = createSearchIntentRouter()
  const intent = router.route({ rawText: content, frontendPrimary: fp })

  // workspace.automationLevel 注入策略引擎
  let workspaceAutomation: "L1" | "L2" | "L3" | "L4" | undefined
  try {
    const ws = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { automationLevel: true },
    })
    workspaceAutomation = (ws?.automationLevel as "L1" | "L2" | "L3" | "L4") ?? undefined
  } catch { /* ignore */ }

  const policy = createSearchPolicy({ workspaceMaxAutomationLevel: workspaceAutomation })
  const policyResult = policy.evaluate(intent)

  const envelope = buildSearchTaskEnvelope({
    intent,
    policy: policyResult,
    workflowRunId,
    traceId,
    workspaceId,
    industryId: industryId ?? "default",
    agentId: ctx.userId ?? "anonymous",
  })
  envelope.taskId = taskId

  // ── 2. 创建 SearchTask + TaskEnvelope + WorkflowRun + AuditLog ──
  const actor = input.actor ?? (await actorFromSession().catch(() => "anonymous")) ?? "anonymous"
  const resolvedUserId = ctx.userId || "anonymous"

  // 预审计（pending）
  const auditEntry = await createAuditEntry({
    actor,
    action: "search.dispatch",
    targetType: "search",
    targetId: taskId,
    detail: `chat-bridge 派发搜索任务: ${intent.type}`,
    riskLevel: policyResult.riskLevel === "L3_high" || policyResult.riskLevel === "L4_critical" ? "high" : "medium",
    workspaceId,
    workflowRunId,
    traceId,
    automationLevel: workspaceAutomation ?? "L2",
    triggeredBy: "user",
    contextSnapshot: {
      intentType: intent.type,
      engineType: policyResult.enginePreference[0],
      frontendPrimary: fp,
      source: "chat-bridge",
    },
  }).catch(() => ({ auditId: "" }))

  // 创建 WorkflowRun
  try {
    const workflowId = `chat-bridge-${workspaceId}`
    await prisma.workflow.upsert({
      where: { id: workflowId },
      update: { status: "active" },
      create: {
        id: workflowId,
        workspaceId,
        name: "Chat Bridge Search",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    })
    const existingRun = await prisma.workflowRun.findUnique({
      where: { runId: workflowRunId },
    })
    if (!existingRun) {
      await prisma.workflowRun.create({
        data: {
          runId: workflowRunId,
          workspaceId,
          workflowId,
          status: "running",
          triggeredBy: actor,
          triggerType: "agent-dispatch",
          inputContext: { taskId, intentType: intent.type, source: "chat-bridge" },
          startedAt: new Date(),
        },
      })
    } else {
      // 存在运行记录，更新其状态与 inputContext，防止唯一约束冲突
      await prisma.workflowRun.update({
        where: { runId: workflowRunId },
        data: {
          status: "running",
          inputContext: { taskId, intentType: intent.type, source: "chat-bridge" },
        },
      })
    }
  } catch (err) {
    logger.error("[chat-search-bridge] WorkflowRun 创建失败", { taskId, error: err instanceof Error ? err.message : String(err) })
    return { userText: "", systemContext: undefined }
  }

  // 创建 TaskEnvelope
  try {
    await prisma.taskEnvelope.create({
      data: {
        taskId,
        workflowRunId,
        workspaceId,
        actionType: `search.${intent.type}`,
        input: cleanJson({ query: intent.query, intentType: intent.type, frontendPrimary: fp }),
        automationLevel: "L2",
        riskLevel: policyResult.riskLevel === "L1_low" ? "low" : policyResult.riskLevel === "L2_medium" ? "medium" : "high",
        idempotencyKey,
        callbackTarget: "/api/chat",
        policySnapshotVersion: CHAT_SEARCH_POLICY_VERSION,
        version: "1.0",
        status: "pending",
      },
    })
  } catch (err) {
    logger.error("[chat-search-bridge] TaskEnvelope 创建失败", { taskId, error: err instanceof Error ? err.message : String(err) })
    return { userText: "", systemContext: undefined }
  }

  // 创建 SearchTask
  try {
    await prisma.searchTask.create({
      data: {
        taskId,
        workspaceId,
        workflowRunId,
        traceId,
        industryId: industryId ?? null,
        userId: resolvedUserId,
        intentType: intent.type,
        riskLevel: policyResult.riskLevel,
        engineType: policyResult.enginePreference[0] ?? "general",
        approvalStatus: policyResult.requiresApproval ? "pending" : "approved",
        query: intent.query,
        targetJson: cleanJson({
          entities: intent.entities,
          frontendPrimary: fp,
          source: "chat-bridge",
        }),
        planJson: cleanJson({ enginePriority: policyResult.enginePreference }),
        executionStatus: "dispatched",
        idempotencyKey,
      },
    })
  } catch (err) {
    logger.error("[chat-search-bridge] SearchTask 创建失败", { taskId, error: err instanceof Error ? err.message : String(err) })
    return { userText: "", systemContext: undefined }
  }

  // ── 3. 根据意图类型同步执行 ────────────────────────────────────
  let userText = ""
  let systemContext: string | undefined
  let executionStatus: "succeeded" | "failed" = "succeeded"
  let failureReason: string | null = null

  try {
    if (intent.type === "direct_url_fetch") {
      // SEARCH-V3-#C3：先检查是否为社交平台 URL
      const socialConnector = createSocialConnector()
      const socialResult = await socialConnector.process({
        input: intent.query,
        workspaceId,
        workflowRunId,
        traceId,
        taskId,
      })

      if (socialResult.isSocial && socialResult.formattedText) {
        // 社交平台已处理（public-index 索引摘要 / captcha-handoff / unsupported / error）
        userText = `\n\n${socialResult.formattedText}`

        // 创建 SearchActionReceipt（社交平台访问）
        await createSearchReceipt({
          taskId, workspaceId, workflowRunId, traceId,
          engineType: "social",
          outcome: socialResult.status === "success" ? "success" : "failure",
          durationMs: 0,
          sourceUrls: socialResult.sourceUrls,
          failureReason: socialResult.failureReason,
          accessMode: socialResult.accessMode,
          engineId: `social:${socialResult.platformId}`,
        })

        // 审计
        void writeAuditLog({
          actor: "chat-bridge",
          action: "social.url.processed",
          targetType: "search_task",
          targetId: taskId,
          detail: `social: platform=${socialResult.platformId} capability=${socialResult.capability} status=${socialResult.status}`,
          riskLevel: socialResult.riskLevel === "L3_high" || socialResult.riskLevel === "L4_critical" ? "high" : "low",
          workspaceId,
          workflowRunId,
        }).catch(() => {})
      } else if (socialResult.isSocial && socialResult.capability === "browser-public-page") {
        // 社交平台但走 browser-public-page：委托给 executeSearchTask（BrowserRuntime L0→L1）
        const result = await executeUrlFetchViaSearchTask(taskId, envelope, workspaceId, ctx.userId ?? undefined)
        userText = result.userText
        systemContext = result.systemContext
      } else {
        // 非社交平台：走 executeSearchTask（BrowserRuntime L0→L1→L2→L3）
        const result = await executeUrlFetchViaSearchTask(taskId, envelope, workspaceId, ctx.userId ?? undefined)
        userText = result.userText
        systemContext = result.systemContext
      }
    } else if (fp === "deep_research" || DEEP_RESEARCH_RE.test(content)) {
      // 深度研究：走 executeDeepResearch（Tavily + LLM）
      const topic = content.replace(DEEP_RESEARCH_RE, "").replace(/\[🔌 关联连接器: Web 浏览器搜索( \(api\))?\]/gi, "").trim()
      const result = await executeDeepResearchForChat(taskId, workspaceId, workflowRunId, traceId, topic)
      userText = result.userText
      systemContext = result.systemContext
    } else if (NORMAL_SEARCH_RE.test(content) || content.includes("Web 浏览器搜索") || fp === "search" || detectTemporalQuery(content).isTemporallySensitive) {
      // 普通搜索：走 multiSearch（6 引擎聚合）— 含正则匹配 + 时间敏感检测
      const searchQuery = content
        .replace(/\[🔌 关联连接器: Web 浏览器搜索( \(api\))?\]/gi, "")
        .replace(/搜索|帮我查一下|查一下|查找|找一下/g, "")
        .trim()
      if (searchQuery.length > 1) {
        const result = await executeSearchForChat(taskId, workspaceId, workflowRunId, traceId, searchQuery)
        userText = result.userText
      }
    } else {
      // 兜底：也走搜索
      const result = await executeSearchForChat(taskId, workspaceId, workflowRunId, traceId, content.trim())
      userText = result.userText
    }
  } catch (err) {
    executionStatus = "failed"
    failureReason = err instanceof Error ? err.message : String(err)
    userText = `\n\n【系统联网搜索失败】：${failureReason}\n`
    logger.error("[chat-search-bridge] 执行失败", { taskId, error: failureReason })
  }

  // ── 4. 更新 SearchTask 终态 ────────────────────────────────────
  try {
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus,
        lastFailureReason: failureReason,
        lastErrorMessage: failureReason,
        attempts: { increment: 1 },
        completedAt: new Date(),
      },
    })
  } catch { /* ignore */ }

  // 更新 TaskEnvelope + WorkflowRun
  try {
    await prisma.taskEnvelope.updateMany({
      where: { taskId, workspaceId },
      data: { status: executionStatus === "succeeded" ? "completed" : "failed" },
    })
    await prisma.workflowRun.updateMany({
      where: { runId: workflowRunId, workspaceId },
      data: { status: executionStatus === "succeeded" ? "completed" : "failed", completedAt: new Date() },
    })
  } catch { /* ignore */ }

  // 更新审计
  try {
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: executionStatus === "succeeded" ? "success" : "failed",
      detail: `chat-bridge ${executionStatus}: taskId=${taskId}`,
    })
  } catch { /* ignore */ }

  return { userText, systemContext, taskId, traceId }
}

// ─── URL 抓取（通过 SearchTask / BrowserRuntime）─────────────────────────

async function executeUrlFetchViaSearchTask(
  taskId: string,
  envelope: ReturnType<typeof buildSearchTaskEnvelope>,
  workspaceId: string,
  userId?: string,
): Promise<{ userText: string; systemContext?: string }> {
  // executeSearchTask 是 async void 返回，但内部会落库 receipt + evidence
  // 这里 await 它以确保执行完成后再读取 evidence
  await executeSearchTask({ taskId, envelope, workspaceId, userId })

  // 读取执行结果
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    select: { id: true, executionStatus: true, lastFailureReason: true, lastErrorMessage: true },
  })
  if (!task) {
    return { userText: `\n\n【系统抓取失败】：SearchTask 不存在\n` }
  }

  if (task.executionStatus === "failed") {
    const reason = task.lastFailureReason ?? "unknown"
    const errMsg = task.lastErrorMessage ?? ""
    return {
      userText: `\n\n【系统抓取失败】\n失败原因：${reason}\n错误信息：${errMsg}\n`,
    }
  }

  // 读取 evidence
  const evidence = await prisma.searchEvidenceRecord.findUnique({
    where: { searchTaskId: task.id },
    select: { sourceUrls: true, resultSnippets: true },
  })

  if (!evidence) {
    return { userText: `\n\n【系统已尝试抓取，但未获得有效内容】\n` }
  }

  const sourceUrls: string[] = safeJsonArray(evidence.sourceUrls)
  const snippets: Array<{ url?: string; title?: string; snippet?: string }> = safeJsonArray(evidence.resultSnippets)

  let userText = `\n\n【系统已通过 BrowserRuntime（L0→L1→L2→L3）为您抓取网页内容】\n`
  userText += `来源 URL：${sourceUrls.join(", ") || "(无)"}\n`
  if (snippets.length > 0) {
    userText += `内容摘要：\n`
    for (const s of snippets.slice(0, 5)) {
      userText += `  - ${s.title ?? "(无标题)"}: ${s.snippet ?? "(无摘要)"}\n`
    }
  }

  return { userText }
}

// ─── 普通搜索（通过 multiSearch 6 引擎聚合）──────────────────────────────

async function executeSearchForChat(
  taskId: string,
  workspaceId: string,
  workflowRunId: string,
  traceId: string,
  query: string,
): Promise<{ userText: string }> {
  const startedAt = Date.now()

  // ─── SEARCH-V3-#C6：缓存查询 ────────────────────────────────
  const cacheLookup = await lookupSearchQueryCache(workspaceId, query, "multi-search")
  if (cacheLookup.hit && cacheLookup.entry) {
    const durationMs = Date.now() - startedAt
    const cachedExcerpt = cacheLookup.entry.excerpt

    // 缓存命中：生成 receipt（标记 cacheHit=true），不重复网络请求
    await createSearchReceipt({
      taskId, workspaceId, workflowRunId, traceId,
      engineType: "general",
      outcome: "success",
      durationMs,
      sourceUrls: [cacheLookup.entry.sourceUrl],
      cacheHit: true,
      accessMode: "indexed-snippet",
      engineId: "multi-search-cache",
    })

    // 审计
    void writeAuditLog({
      actor: "chat-bridge",
      action: "search.cache.hit",
      targetType: "search_task",
      targetId: taskId,
      detail: `multiSearch cache hit: query="${query.slice(0, 50)}"`,
      riskLevel: "low",
      workspaceId,
      workflowRunId,
    }).catch(() => {})

    return { userText: cachedExcerpt }
  }

  let result: MultiSearchResult
  try {
    // fetchContent=false：避免对 top 结果二次抓正文（此主机 Exa 免费限流 + 目标站慢，
    //   串行 Exa→curl→fetch 降级会把普通搜索拖到 ~60s）。必应RSS 摘要已足够，与深度研究一致。
    result = await multiSearch(query, 3, false, { workspaceId })
  } catch (err) {
    // 搜索失败：创建失败 receipt
    await createSearchReceipt({
      taskId, workspaceId, workflowRunId, traceId,
      engineType: "general",
      outcome: "failure",
      failureReason: "network_error",
      errorMessage: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
      sourceUrls: [],
      engineId: "multi-search",
    })
    throw err
  }

  const durationMs = Date.now() - startedAt

  // ─── SEARCH-V3-#C6：结果去重 ────────────────────────────────
  const dedupedResults = dedupSearchResults(
    result.results.map((r) => ({
      url: r.link,
      snippet: r.snippet,
      title: r.title,
    })),
  )
  // 将去重后的结果回填到 result（保持 MultiSearchResult 结构）
  result.results = dedupedResults.map((r) => ({
    title: r.title ?? "",
    link: r.url,
    snippet: r.snippet ?? "",
    engine: "deduped",
  }))

  const sourceUrls = result.results.map((r) => r.link).filter(Boolean)

  // 创建 SearchActionReceipt
  await createSearchReceipt({
    taskId, workspaceId, workflowRunId, traceId,
    engineType: "general",
    outcome: "success",
    durationMs,
    sourceUrls,
    accessMode: "indexed-snippet",
    engineId: `multi-search:${result.enginesUsed.join("+")}`,
  })

  // 创建 SearchEvidenceRecord
  const snippets = result.results.map((r) => ({
    url: r.link,
    title: r.title,
    snippet: r.snippet,
  }))
  await createSearchEvidence({
    taskId, workspaceId, workflowRunId, traceId,
    sourceUrls,
    snippets,
  })

  // ─── SEARCH-V3-#C6：写入缓存 ────────────────────────────────
  const formattedText = formatMultiSearchResult(result, query)
  void writeSearchQueryCache({
    workspaceId,
    query,
    provider: "multi-search",
    results: formattedText,
    resultCount: result.results.length,
  }).catch(() => {})

  // 审计
  void writeAuditLog({
    actor: "chat-bridge",
    action: "search.task.executed",
    targetType: "search_task",
    targetId: taskId,
    detail: `multiSearch: engines=${result.enginesUsed.join(",")} results=${result.results.length}`,
    riskLevel: "low",
    workspaceId,
    workflowRunId,
  }).catch(() => {})

  // 格式化结果（带系统自动搜索前缀，告知 LLM 这是实时数据而非训练数据）
  const SEARCH_RESULT_PREFIX = `\n\n[系统自动联网搜索 — 以下为实时网络搜索结果，非 LLM 训练数据。请基于此回答用户问题，每条关键信息必须标注来源链接]\n`;
  return { userText: SEARCH_RESULT_PREFIX + formattedText }
}

// ─── 深度研究（通过 executeDeepResearch Tavily+LLM）──────────────────────

async function executeDeepResearchForChat(
  taskId: string,
  workspaceId: string,
  workflowRunId: string,
  traceId: string,
  topic: string,
): Promise<{ userText: string; systemContext: string }> {
  const startedAt = Date.now()
  let result: DeepResearchResult
  try {
    result = await executeDeepResearch(topic, { workspaceId })
  } catch (err) {
    await createSearchReceipt({
      taskId, workspaceId, workflowRunId, traceId,
      engineType: "general",
      outcome: "failure",
      failureReason: "network_error",
      errorMessage: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
      sourceUrls: [],
    })
    throw err
  }

  const durationMs = Date.now() - startedAt

  // 创建 SearchActionReceipt
  await createSearchReceipt({
    taskId, workspaceId, workflowRunId, traceId,
    engineType: "general",
    outcome: "success",
    durationMs,
    sourceUrls: result.sourceUrls,
  })

  // 创建 SearchEvidenceRecord
  const snippets = result.rounds.flatMap((r) =>
    r.findings.map((f) => ({
      title: `第${r.round}轮发现`,
      snippet: f,
    })),
  )
  await createSearchEvidence({
    taskId, workspaceId, workflowRunId, traceId,
    sourceUrls: result.sourceUrls,
    snippets,
  })

  // 审计
  void writeAuditLog({
    actor: "chat-bridge",
    action: "search.task.executed",
    targetType: "search_task",
    targetId: taskId,
    detail: `deepResearch: mode=${result.mode} rounds=${result.totalRounds} sources=${result.sourceUrls.length}`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId,
  }).catch(() => {})

  // userText 只放简短提示，synthesis 放 systemContext
  // SEARCH-V3-#C5：适配新的 mode 枚举（multi-search 优先 / tavily 保底 / duckduckgo 降级 / db-fallback）
  const modeLabel = result.mode === "llm+multi-search"
    ? "multiSearch + LLM"
    : result.mode === "llm+tavily"
      ? "Tavily + LLM（保底）"
      : result.mode === "llm+duckduckgo"
        ? "DuckDuckGo + LLM（降级）"
        : "DB 降级模式"
  const degradedTag = result.degraded ? " [降级]" : ""
  const budgetTag = result.budget
    ? `，预算 ${result.budget.actualTokens}/${result.budget.plannedTokens} tokens`
    : ""
  const stopTag = result.stopReason ? `，停止原因: ${result.stopReason}` : ""
  const userText = `\n\n[系统自动联网搜索 — 以下为深度研究实时结果，非 LLM 训练数据。请基于此回答用户问题，每条关键信息必须标注来源 URL。${modeLabel}${degradedTag}，${result.totalRounds} 轮，耗时 ${Math.round(result.totalDurationMs / 1000)}s${budgetTag}${stopTag}]`

  const roundsSummary = result.rounds.length > 0
    ? `\n\n研究过程：共 ${result.totalRounds} 轮迭代` +
      result.rounds.map((r) =>
        `\n  第 ${r.round} 轮：搜索 "${r.queries.join(" / ")}" → 发现 ${r.findings.length} 条关键信息（${Math.round(r.durationMs / 1000)}s）`
      ).join("")
    : ""
  const sources = result.sourceUrls.length > 0
    ? `\n\n参考来源：\n${result.sourceUrls.map((u, i) => `  ${i + 1}. ${u}`).join("\n")}`
    : ""
  const systemContext = `深度研究主题：${topic}${roundsSummary}\n\n${result.synthesis}${sources}`

  return { userText, systemContext }
}

// ─── SearchActionReceipt 创建辅助 ────────────────────────────────────────

interface CreateReceiptInput {
  taskId: string
  workspaceId: string
  workflowRunId: string
  traceId: string
  engineType: string
  outcome: "success" | "failure"
  durationMs: number
  sourceUrls: string[]
  failureReason?: string
  errorMessage?: string
  /** SEARCH-V3-#C6：缓存命中标记 */
  cacheHit?: boolean
  /** SEARCH-V3-#C1：访问模式 */
  accessMode?: string
  /** SEARCH-V3-#C2：引擎标识 */
  engineId?: string
  /** SEARCH-V3-#C2：尝试序号 */
  attempt?: number
}

async function createSearchReceipt(input: CreateReceiptInput): Promise<void> {
  try {
    const task = await prisma.searchTask.findUnique({
      where: { taskId: input.taskId },
      select: { id: true },
    })
    if (!task) return

    const receiptId = `rcpt-${crypto.randomUUID()}`
    await prisma.searchActionReceipt.create({
      data: {
        receiptId,
        searchTaskId: task.id,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        engineType: input.engineType,
        outcome: input.outcome,
        executedAt: new Date(),
        sourceUrls: JSON.stringify(input.sourceUrls),
        failureReason: input.failureReason ?? null,
        errorMessage: input.errorMessage ?? null,
        durationMs: input.durationMs,
        cacheHit: input.cacheHit ?? false,
        accessMode: input.accessMode ?? null,
        engineId: input.engineId ?? null,
        attempt: input.attempt ?? null,
        version: "1.0.0",
      },
    })
  } catch (err) {
    logger.error("[chat-search-bridge] SearchActionReceipt 创建失败", {
      taskId: input.taskId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── SearchEvidenceRecord 创建辅助 ───────────────────────────────────────

interface CreateEvidenceInput {
  taskId: string
  workspaceId: string
  workflowRunId: string
  traceId: string
  sourceUrls: string[]
  snippets: Array<{ url?: string; title?: string; snippet?: string }>
}

async function createSearchEvidence(input: CreateEvidenceInput): Promise<void> {
  try {
    const task = await prisma.searchTask.findUnique({
      where: { taskId: input.taskId },
      select: { id: true },
    })
    if (!task) return

    const evidencePackId = `evp-${crypto.randomUUID()}`
    await prisma.searchEvidenceRecord.upsert({
      where: { searchTaskId: task.id },
      create: {
        evidencePackId,
        searchTaskId: task.id,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        sourceUrls: JSON.stringify(input.sourceUrls),
        resultSnippets: JSON.stringify(input.snippets),
        generatedAt: new Date(),
        version: "1.0.0",
      },
      update: {
        sourceUrls: JSON.stringify(input.sourceUrls),
        resultSnippets: JSON.stringify(input.snippets),
        generatedAt: new Date(),
        version: "1.0.0",
      },
    })
  } catch (err) {
    logger.error("[chat-search-bridge] SearchEvidenceRecord 创建失败", {
      taskId: input.taskId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── 工具函数 ────────────────────────────────────────────────────────────

function safeJsonArray(value: string | null | undefined): never[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as never[]) : []
  } catch {
    return []
  }
}

function cleanJson(value: unknown): Prisma.InputJsonValue {
  if (value === null || value === undefined) return null as unknown as Prisma.InputJsonValue
  if (typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : (null as unknown as Prisma.InputJsonValue)
  if (Array.isArray(value)) {
    return value.map((v) => (v === undefined ? null : cleanJson(v))) as Prisma.InputJsonValue
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>
    const out: Record<string, Prisma.InputJsonValue> = {}
    for (const key of Object.keys(obj)) {
      const v = obj[key]
      if (v === undefined) continue
      out[key] = cleanJson(v)
    }
    return out
  }
  return null as unknown as Prisma.InputJsonValue
}
