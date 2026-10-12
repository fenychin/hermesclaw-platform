/**
 * 慢道管线（C+D 阶段：知识检索 → 三源证据融合 → 证据注入系统提示）
 *
 * 职责：
 * 1. 调用 executeKnowledgeRetrieval（复用 harness-bridge，零新代码）
 * 2. 若 grounded：与外部上下文（Web 搜索结果 + 项目文件）进行三源融合
 * 3. 检测跨源冲突，显式标注
 * 4. 若非 grounded（空库/ACL 拒绝/服务降级）：短路回快道（不注入证据）
 *
 * 设计原则（对齐接线分析 §11.3 C+D 阶段与附录 A.4）：
 * - 检索与收敛是确定性代码，零 LLM
 * - 空库/无证据时禁止编造，直接降级直答
 * - 三源融合：KB + Web + 项目文件，各自标注来源
 * - 冲突检测：不提冲突则静默，提到则显式标注
 * - 证据注入走 system prompt 追加（不污染 user message），与现有 systemContextAppend 同路径
 */
import { executeKnowledgeRetrieval } from "@/lib/server/knowledge/harness-bridge"
import { logger } from "@/lib/logger"
import { fuseEvidenceSources, type EvidenceSource } from "./evidence-fusion"

/** 慢道管线执行结果 */
export interface SlowLanePipelineResult {
  /** 证据注入块（null = 无证据，降级快道） */
  evidenceBlock: string | null
  /** 知识回答状态 */
  answerStatus: string
  /** 证据数量 */
  evidenceCount: number
  /** 检索置信度 0-1 */
  retrievalConfidence: number
  /** 证据回执 ID（审计追溯） */
  receiptId: string | null
  /** 管线耗时 ms */
  pipelineMs: number
  /** D 阶段：融合后的活跃源数量 */
  activeSourceCount: number
  /** D 阶段：冲突发现数 */
  conflictCount: number
}

/**
 * 将单条 KnowledgeEvidence 格式化为证据条目。
 * locator 为 discriminated union，优先取 paragraph 文本。
 */
function formatEvidenceItem(
  evidence: { sourceDigest: string; relevanceScore: number; locator: { type: string; paragraph?: string; page?: number } },
  index: number,
): string {
  const pct = Math.round(evidence.relevanceScore * 100)
  const excerpt = evidence.locator.paragraph ?? `[${evidence.locator.type}]`
  return [
    `证据 ${index + 1} (相关性: ${pct}%):`,
    `来源: ${evidence.sourceDigest}`,
    `内容: ${excerpt}`,
    "",
  ].join("\n")
}

/**
 * 格式化证据集合为系统提示块。
 * 包含证据列表 + 回答要求 + 引用格式约定。
 */
function formatEvidenceBlock(
  evidence: Array<{ sourceDigest: string; relevanceScore: number; locator: { type: string; paragraph?: string; page?: number } }>,
  evidenceCount: number,
  confidence: number,
): string {
  const header = [
    "[知识库检索证据]",
    `以下内容来自企业知识库（检索置信度: ${Math.round(confidence * 100)}%，匹配 ${evidenceCount} 条证据），`,
    "回答时请优先引用这些证据：",
    "",
  ].join("\n")

  const items = evidence.map((e, i) => formatEvidenceItem(e, i)).join("\n")

  const footer = [
    "[回答要求]",
    "- 请基于以上证据回答问题，明确标注引用来源（如「[证据 1]」）",
    "- 如果证据不足以完全回答问题，请明确说明哪些部分来自证据、哪些来自通用知识",
    "- 不要编造证据中不存在的信息",
    "[/知识库检索证据]",
    "",
  ].join("\n")

  return header + items + "\n" + footer
}

/**
 * 执行慢道管线：检索知识库 → 收敛证据 → 格式化证据块。
 *
 * 空库/ACL 拒绝/服务降级时返回 null evidenceBlock，调用方应降级为快道直答。
 *
 * @param workspaceId - 工作空间 ID
 * @param userQuery - 用户原始提问
 * @param taskId - 任务 ID（与 SSE 对话一致）
 * @param workflowRunId - 工作流运行 ID
 * @param actorId - 当前用户 ID
 * @param traceId - 审计追溯 ID
 */
export async function runSlowLanePipeline(params: {
  workspaceId: string
  userQuery: string
  taskId: string
  workflowRunId: string
  actorId: string
  traceId: string
  /** D 阶段：外部系统上下文（来自 injectExternalContext 的 systemContext，含 Web 搜索/深度研究结果） */
  externalSystemContext?: string
  /** D 阶段：外部用户文本（来自 injectExternalContext 的 userText，含 URL/网页抓取内容） */
  externalUserText?: string
}): Promise<SlowLanePipelineResult> {
  const t0 = Date.now()
  const { workspaceId, userQuery, taskId, workflowRunId, actorId, traceId } = params

  logger.info("chat.slow_lane.pipeline.start", {
    workspaceId,
    taskId,
    traceId,
    queryLength: userQuery.length,
  })

  // 1. 知识检索（复用 harness-bridge，零新代码）
  const nodeResult = await executeKnowledgeRetrieval(
    { nodeId: `slow-lane-${taskId}` },
    { workspaceId, actorId },
    {
      taskId,
      workflowRunId,
      policySnapshotVersion: "1.0.0",
      query: userQuery.slice(0, 2000),
    },
  )

  const pipelineMs = Date.now() - t0

  // 2. 证据收敛判定（确定性代码，零 LLM）
  const answerStatus = nodeResult.output?.answerStatus as string | undefined
  const evidenceCount = (nodeResult.output?.evidenceCount as number) ?? 0
  const confidence = (nodeResult.output?.retrievalConfidence as number) ?? 0
  const receiptId = (nodeResult.output?.evidenceReceiptId as string) ?? null

  const isGrounded = nodeResult.status === "success" && answerStatus === "grounded"

  if (!isGrounded) {
    logger.info("chat.slow_lane.pipeline.short_circuit", {
      workspaceId,
      taskId,
      traceId,
      answerStatus,
      evidenceCount,
      reason: nodeResult.failureReason ?? answerStatus ?? "unknown",
      pipelineMs,
    })
    return {
      evidenceBlock: null,
      answerStatus: answerStatus ?? "unknown",
      evidenceCount,
      retrievalConfidence: confidence,
      receiptId,
      pipelineMs,
      activeSourceCount: 0,
      conflictCount: 0,
    }
  }

  // 3. 格式化证据块（结构化 Markdown，LLM 可解析）
  // 证据在 nodeResult 中不直接暴露，这里通过 receiptId 间接引用。
  // 但 executeKnowledgeRetrieval 返回的 HarnessNodeResultV1 不包含证据详情。
  // 需要从 store 读取证据内容。为保持 pipeline 简洁，此处直接调用 store.query
  // 获取证据详情（query 方法有缓存，二次调用不重复检索）。
  const store = (await import("@/lib/server/knowledge/route-shared")).getKnowledgeStore(workspaceId)
  const queryResult = await store.query({
    taskId,
    workflowRunId,
    tenantId: workspaceId,
    actor: { type: "user", id: actorId, roles: ["viewer"] },
    auditTraceId: traceId,
    policySnapshotId: "1.0.0",
    query: userQuery.slice(0, 2000),
    purpose: "planning_evidence",
    retrievalMode: "hybrid",
    evidenceRequirement: {
      minCitations: 1,
      freshnessPolicy: "prefer_latest",
      allowUnverifiedSources: false,
    },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
  })

  if (queryResult.answerStatus !== "grounded" || queryResult.evidence.length === 0) {
    logger.info("chat.slow_lane.pipeline.no_evidence_after_fetch", {
      workspaceId,
      taskId,
      traceId,
      answerStatus: queryResult.answerStatus,
      evidenceCount: queryResult.evidence.length,
      pipelineMs: Date.now() - t0,
    })
    return {
      evidenceBlock: null,
      answerStatus: queryResult.answerStatus,
      evidenceCount: queryResult.evidence.length,
      retrievalConfidence: queryResult.retrievalConfidence,
      receiptId: queryResult.receipt.receiptId,
      pipelineMs: Date.now() - t0,
      activeSourceCount: 0,
      conflictCount: 0,
    }
  }

  // 4. 构建 KB 证据源
  const kbBlock = formatEvidenceBlock(
    queryResult.evidence.map((e) => ({
      sourceDigest: e.sourceDigest,
      relevanceScore: e.relevanceScore,
      locator: { type: e.locator.type, paragraph: (e.locator as { paragraph?: string }).paragraph, page: (e.locator as { page?: number }).page },
    })),
    queryResult.evidence.length,
    queryResult.retrievalConfidence,
  )

  // 5. D 阶段：三源证据融合（KB + Web + 项目文件）
  const evidenceSources: EvidenceSource[] = [
    {
      source: "kb",
      label: "知识库",
      content: kbBlock,
      itemCount: queryResult.evidence.length,
      confidence: queryResult.retrievalConfidence,
    },
  ]

  // 外部系统上下文（Web 搜索/深度研究结果）
  const webContent = [params.externalSystemContext, params.externalUserText]
    .filter(Boolean)
    .join("\n\n")
  if (webContent.trim()) {
    evidenceSources.push({
      source: "web",
      label: "Web 搜索",
      content: webContent,
      itemCount: 1, // 外部上下文已聚合，不单独计数
      confidence: 0.7, // Web 搜索结果默认置信度
    })
  }

  const fusion = fuseEvidenceSources(evidenceSources)
  const totalPipelineMs = Date.now() - t0

  logger.info("chat.slow_lane.pipeline.grounded", {
    workspaceId,
    taskId,
    traceId,
    evidenceCount: queryResult.evidence.length,
    confidence: queryResult.retrievalConfidence,
    receiptId: queryResult.receipt.receiptId,
    activeSourceCount: fusion.activeSourceCount,
    conflictCount: fusion.conflicts.length,
    pipelineMs: totalPipelineMs,
  })

  return {
    evidenceBlock: fusion.unifiedBlock,
    answerStatus: "grounded",
    evidenceCount: fusion.totalItemCount,
    retrievalConfidence: queryResult.retrievalConfidence,
    receiptId: queryResult.receipt.receiptId,
    pipelineMs: totalPipelineMs,
    activeSourceCount: fusion.activeSourceCount,
    conflictCount: fusion.conflicts.length,
  }
}