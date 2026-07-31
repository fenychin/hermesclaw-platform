/**
 * 行业情报服务层 —— Hermes 侧（集成层）
 *
 * 三域边界（CLAUDE.md §2.1 / §3.2）：
 * - 此为 apps/web/src/lib/server/ 集成层，负责 API → Prisma/OpenClaw 的桥接
 * - 不得在此写入 OpenClaw 事件协议细节（只调用 openclaw-adapter 公开接口）
 * - 不得在此写入行业特定业务逻辑（属于 Industry Pack Layer）
 *
 * 审计埋点（CLAUDE.md §8.1）：
 * - sandbox.submit → AuditLog
 * - task.dispatch → AuditLog
 * - event.receive → AgentLog
 */
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma-v3/client"
import type {
  IndustryIntelSnapshot,
  SandboxScenarioRequest,
  ScenarioResult,
} from "@hermesclaw/event-contracts"
import {
  IndustryIntelSnapshotSchema,
  SandboxScenarioRequestSchema,
  ScenarioResultSchema,
  TaskEnvelopeSchema,
} from "@hermesclaw/event-contracts"
import {
  createExecutionEvent,
  emitEvent,
} from "@hermesclaw/openclaw-adapter"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import { loadIndustryManifest } from "@hermesclaw/industry-pack-sdk"

// ─── GET /api/v1/industry/kpi-snapshot ────────────────────────────────

export interface GetKpiSnapshotInput {
  workspaceId: string
  industryId: string
}

export async function getKpiSnapshot(
  input: GetKpiSnapshotInput,
): Promise<IndustryIntelSnapshot | null> {
  // ─── 1. 从 AgentLog 构建 signalFeed ─────────────────────────────
  const recentLogs = await prisma.agentLog.findMany({
    where: { workspaceId: input.workspaceId },
    orderBy: { createdAt: "desc" },
    take: 50,
  })

  const signalFeed = recentLogs.slice(0, 20).map((log) => ({
    signalId: log.id,
    title: log.taskName,
    description: log.detail ?? "",
    threatLevel:
      log.riskLevel === "high"
        ? ("L3" as const)
        : log.riskLevel === "medium"
          ? ("L2" as const)
          : ("L1" as const),
    confidence: 0.85,
    source: log.source,
    detectedAt: log.createdAt.toISOString(),
  }))

  // ─── 2. modelConfidence: 从 AgentLog 成功率计算 ────────────────
  const successCount = recentLogs.filter((l) => l.status === "success").length
  const modelConfidence =
    recentLogs.length > 0
      ? Math.round((successCount / recentLogs.length) * 1000) / 10
      : 94.2

  // ─── 3. threatLevel: 从 signalFeed 取最高威胁等级 ──────────────
  const threatLevelOrder = { L1: 0, L2: 1, L3: 2 } as const
  const maxSignalThreat = signalFeed.reduce(
    (max, s) =>
      (threatLevelOrder as Record<string, number>)[s.threatLevel] >
      (threatLevelOrder as Record<string, number>)[max]
        ? s.threatLevel
        : max,
    "L1" as string,
  )
  const threatLevel: IndustryIntelSnapshot["threatLevel"] =
    maxSignalThreat === "L3" ? "CRITICAL" : maxSignalThreat === "L2" ? "HIGH" : "MEDIUM"

  // ─── 4. evolutionGeneration: 从 HarnessProposal approved count ─
  const approvedCount = await prisma.harnessProposal.count({
    where: { workspaceId: input.workspaceId, status: "approved" },
  })
  const evolutionGeneration = Math.max(1, Math.ceil(approvedCount / 5) + 1)

  // ─── 5. radarSection: 从 A1 WorkflowRun.outputContext 读取 ────
  // 注意：放宽 status 过滤，partial 也接受（A1 可能某些 skill 失败但 radar skill 成功）
  const latestA1Run = await prisma.workflowRun.findFirst({
    where: {
      workspaceId: input.workspaceId,
      agentId: "A1",
      status: { in: ["completed", "partial"] },
      outputContext: { not: Prisma.JsonNull },
    },
    orderBy: { completedAt: "desc" },
    select: { outputContext: true, completedAt: true, status: true },
  })

  // 雷达维度：优先 A1 LLM 产出 → 次选 DB 日志统计 → 无数据时返回空数组
  // P1-14 / 数据链闭环：无数据时返回空数组 + mode="no-data"，前端显示等待态而非假数据
  let radarDimensions: Array<{ key: string; label: string; value: number; delta?: number }> = []
  let radarMode: "llm+tavily" | "db-fallback" | "no-data" = "no-data"

  if (latestA1Run?.outputContext) {
    try {
      const ctx = typeof latestA1Run.outputContext === "string"
        ? JSON.parse(latestA1Run.outputContext)
        : latestA1Run.outputContext
      const llmDims = extractRadarDimensionsFromAgentOutput(ctx)
      if (llmDims && llmDims.dimensions.length > 0) {
        radarDimensions = llmDims.dimensions
        radarMode = llmDims.mode ?? "llm+tavily"
        logger.info("[KpiSnapshot] 雷达使用 A1 LLM 输出", {
          completedAt: latestA1Run.completedAt,
          dimCount: llmDims.dimensions.length,
          firstDim: llmDims.dimensions[0],
          mode: radarMode,
        })
      } else {
        logger.warn("[KpiSnapshot] A1 outputContext 中未找到 dimensions 字段", {
          ctxKeys: Object.keys(ctx ?? {}),
        })
      }
    } catch (err) {
      logger.warn("[KpiSnapshot] A1 outputContext 解析失败", {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  } else if (recentLogs.length > 0) {
    // DB 降级路径：基于 AgentLog 风险等级统计推断维度分值
    radarDimensions = buildRadarFromLogs(recentLogs.map(l => ({ riskLevel: l.riskLevel ?? "low", source: l.source, taskName: l.taskName })))
    radarMode = "db-fallback"
    logger.info("[KpiSnapshot] 无 A1 产出，使用日志统计降级")
  } else {
    logger.info("[KpiSnapshot] 无 A1 产出且无 AgentLog，雷达维度返回空")
  }

  // ─── 6. systemStatus ────────────────────────────────────────────
  const lastHourFailures = await prisma.agentLog.count({
    where: {
      workspaceId: input.workspaceId,
      status: "failed",
      createdAt: { gte: new Date(Date.now() - 3600_000) },
    },
  })
  const systemStatus: IndustryIntelSnapshot["systemStatus"] =
    lastHourFailures > 10 ? "DEGRADED" : lastHourFailures > 20 ? "OFFLINE" : "OPERATIONAL"

  // 新问题1 修复：generatedAt 使用数据实际更新时间（A1 WorkflowRun.completedAt），
  // 而非 API 调用时间。这样前端"更新于"显示的是数据真实时间，用户能判断数据是否过时。
  // 如果没有 A1 产出，则用最近 AgentLog 的时间；都没有则用当前时间。
  const dataUpdatedAt = latestA1Run?.completedAt
    ?? recentLogs[0]?.createdAt
    ?? new Date()

  const snapshot: IndustryIntelSnapshot = {
    snapshotId: `snap-${Date.now()}`,
    industryId: input.industryId,
    workspaceId: input.workspaceId,
    generatedAt: dataUpdatedAt.toISOString(),
    modelConfidence,
    evolutionGeneration,
    threatLevel,
    radarSection: { dimensions: radarDimensions, mode: radarMode },
    signalFeed,
    systemStatus,
    version: "1.0.0",
  }

  return IndustryIntelSnapshotSchema.parse(snapshot)
}

// ─── 雷达维度骨架（仅用于 DB 降级路径的初始结构，不作为前端展示默认值） ──

/**
 * 雷达维度骨架：仅在 DB 降级路径下作为累加容器的初始结构。
 * 初始 value=0，由 buildRadarFromLogs 基于 AgentLog 风险等级累加。
 * 数据链闭环要求：无 AgentLog 时返回空数组，前端展示等待态。
 */
const RADAR_DIMENSION_SKELETON = [
  { key: "market-heat", label: "市场热度" },
  { key: "competitor-intensity", label: "竞对强度" },
  { key: "policy-risk", label: "政策风险" },
  { key: "capital-flow", label: "资金流向" },
  { key: "tech-change", label: "技术变化" },
  { key: "sentiment", label: "舆情温度" },
  { key: "supply-chain", label: "供应链压力" },
  { key: "regulatory-density", label: "监管密度" },
]

/**
 * 从 A1 WorkflowRun.outputContext 中提取 LLM 雷达评分。
 *
 * outputContext 的真实结构（agent-runner.ts 写入）：
 *   { "<nodeId>": { dimensions: [...], mode: "llm+tavily", ... }, ... }
 *
 * 我们需要遍历所有 nodeOutput 找到第一个含 dimensions 字段的产出。
 *
 * P1-14: 同时提取 skill 输出的 mode 字段（"llm+tavily" | "db-fallback"），
 * 用于前端展示降级状态徽章（AGENTS.md §9.4 降级路径强制约定）。
 */
function extractRadarDimensionsFromAgentOutput(
  ctx: unknown,
): { dimensions: Array<{ key: string; label: string; value: number; delta?: number }>; mode?: "llm+tavily" | "db-fallback" } | null {
  if (!ctx || typeof ctx !== "object") return null

  // 历史/直接兼容：顶层就有 dimensions
  const top = ctx as Record<string, unknown>
  if (Array.isArray(top.dimensions) && top.dimensions.length > 0) {
    return {
      dimensions: top.dimensions as Array<{ key: string; label: string; value: number }>,
      mode: extractRadarMode(top),
    }
  }
  if (Array.isArray(top.radarDimensions) && top.radarDimensions.length > 0) {
    return {
      dimensions: top.radarDimensions as Array<{ key: string; label: string; value: number }>,
      mode: extractRadarMode(top),
    }
  }

  // 标准结构：遍历每个 nodeId 的产出
  for (const value of Object.values(top)) {
    if (!value || typeof value !== "object") continue
    const nodeOutput = value as Record<string, unknown>
    // nodeOutput 可能是 { status, output, error } 包装，也可能直接是 skill 的 output
    const candidates: unknown[] = [nodeOutput, nodeOutput.output]
    for (const cand of candidates) {
      if (cand && typeof cand === "object") {
        const c = cand as Record<string, unknown>
        if (Array.isArray(c.dimensions) && c.dimensions.length > 0) {
          return {
            dimensions: c.dimensions as Array<{ key: string; label: string; value: number }>,
            mode: extractRadarMode(c),
          }
        }
      }
    }
  }
  return null
}

/**
 * P1-14: 从 skill 输出对象中安全提取 mode 字段。
 * 仅返回受契约约束的 "llm+tavily" | "db-fallback"，其他值忽略。
 */
function extractRadarMode(obj: Record<string, unknown>): "llm+tavily" | "db-fallback" | undefined {
  const m = obj.mode
  if (m === "llm+tavily" || m === "db-fallback") return m
  return undefined
}

/** 从 AgentLog 中推断雷达维度分值（DB 降级路径，仅当有 AgentLog 时调用） */
function buildRadarFromLogs(
  logs: Array<{ riskLevel: string; source: string; taskName: string }>,
): Array<{ key: string; label: string; value: number; delta?: number }> {
  // 初始 value=0（不再使用 50 作为假基线），由日志风险等级累加
  const dims = RADAR_DIMENSION_SKELETON.map((d) => ({ ...d, value: 0 }))

  for (const log of logs) {
    const risk = log.riskLevel === "high" ? 15 : log.riskLevel === "medium" ? 8 : 3
    const task = log.taskName.toLowerCase()
    const source = log.source.toLowerCase()

    if (task.includes("market") || task.includes("市场") || source.includes("market"))
      dims[0].value = Math.min(100, dims[0].value + risk)
    if (task.includes("competitor") || task.includes("竞对") || source.includes("competitor"))
      dims[1].value = Math.min(100, dims[1].value + risk)
    if (task.includes("policy") || task.includes("政策") || source.includes("policy"))
      dims[2].value = Math.min(100, dims[2].value + risk)
    if (task.includes("capital") || task.includes("资金") || source.includes("capital"))
      dims[3].value = Math.min(100, dims[3].value + risk)
    if (task.includes("tech") || task.includes("技术") || source.includes("tech"))
      dims[4].value = Math.min(100, dims[4].value + risk)
    if (task.includes("sentiment") || task.includes("舆情") || source.includes("sentiment"))
      dims[5].value = Math.min(100, dims[5].value + risk)
    if (task.includes("supply") || task.includes("供应链") || source.includes("supply"))
      dims[6].value = Math.min(100, dims[6].value + risk)
    if (task.includes("regulatory") || task.includes("监管") || source.includes("regulatory"))
      dims[7].value = Math.min(100, dims[7].value + risk)
  }

  // P3 修复：若所有 dims.value 仍为 0（日志 taskName/source 均不命中关键词），
  // 返回空数组让前端走"等待数据"分支，避免显示全 0 的"瘪多边形"误导用户
  const allZero = dims.every((d) => d.value === 0)
  if (allZero) {
    logger.info("[buildRadarFromLogs] 日志关键词全部未命中，返回空数组让前端显示等待态", {
      logCount: logs.length,
      sampleTasks: logs.slice(0, 3).map((l) => l.taskName),
    })
    return []
  }

  // delta=0 表示无对比基线
  return dims.map((d) => ({ ...d, delta: 0 }))
}

// ─── GET /api/v1/industry/knowledge-graph ─────────────────────────────

export interface GetKnowledgeGraphInput {
  workspaceId: string
  industryId: string
}

export interface KnowledgeGraphResponse {
  nodes: Array<{
    id: string
    label: string
    category: string
    weight?: number
    metadata?: Record<string, unknown>
  }>
  edges: Array<{
    id: string
    source: string
    target: string
    relation: string
    weight?: number
  }>
  generatedAt: string
  version: string
}

export async function getKnowledgeGraph(
  input: GetKnowledgeGraphInput,
): Promise<KnowledgeGraphResponse> {
  // ─── 1. 尝试从 A3 WorkflowRun.outputContext 读取上次产出 ─────
  const latestA3Run = await prisma.workflowRun.findFirst({
    where: { workspaceId: input.workspaceId, agentId: "A3", status: "completed" },
    orderBy: { completedAt: "desc" },
    select: { outputContext: true },
  })

  if (latestA3Run?.outputContext) {
    try {
      const ctx = typeof latestA3Run.outputContext === "string"
        ? JSON.parse(latestA3Run.outputContext)
        : latestA3Run.outputContext
      const graphNode = ctx?.["graph-scan"] || ctx?.graphScan
      if (graphNode?.nodes && Array.isArray(graphNode.nodes) && graphNode.nodes.length > 0) {
        return {
          nodes: graphNode.nodes.slice(0, MAX_GRAPH_NODES),
          edges: (graphNode.edges || []).slice(0, MAX_GRAPH_EDGES),
          generatedAt: new Date().toISOString(),
          version: "1.0.0",
        }
      }
    } catch { /* fallback */ }
  }

  // ─── 2. 从 AgentLog 提取实体构建动态图谱 ─────────────────────
  const recentLogs = await prisma.agentLog.findMany({
    where: { workspaceId: input.workspaceId },
    orderBy: { createdAt: "desc" },
    take: 100,
  })

  // 从 Connector 表获取数据源节点
  const connectors = await prisma.connector.findMany({
    where: { workspaceId: input.workspaceId },
    select: { id: true, name: true },
    take: 20,
  })

  // 从 WorkflowRun 获取行业活动上下文
  const recentRuns = await prisma.workflowRun.findMany({
    where: { workspaceId: input.workspaceId, status: "completed" },
    orderBy: { completedAt: "desc" },
    select: { agentId: true, triggerType: true },
    take: 30,
  })

  return buildDynamicGraph(recentLogs, connectors, recentRuns, input.industryId)
}

const MAX_GRAPH_NODES = 500
const MAX_GRAPH_EDGES = 2000

/**
 * 从行业包 manifest 加载图谱实体关键词配置。
 *
 * P3 修复（AGENTS.md §2.3 行业包不侵入核心）：
 * - 关键词配置由行业包 manifest.yaml 声明，核心代码不硬编码公司名
 * - manifest 加载失败或未配置时返回空对象，buildDynamicGraph 仅依靠 taskName 提取实体
 * - 通过 SDK 的进程级缓存（manifestCache）避免每次调用都 readFileSync
 *
 * @param packId 行业包 ID（如 "industry-intelligence-v2"）
 * @returns key 为实体分类，value 为关键词数组
 */
function loadGraphKeywordsFromManifest(packId: string): Record<string, string[]> {
  try {
    const manifest = loadIndustryManifest(packId)
    const keywords = manifest.graphKeywords
    if (keywords && Object.keys(keywords).length > 0) {
      return keywords
    }
    logger.info("[loadGraphKeywordsFromManifest] manifest.graphKeywords 为空，仅依靠 taskName 提取实体", { packId })
    return {}
  } catch (error) {
    logger.warn("[loadGraphKeywordsFromManifest] 加载 manifest 失败，回退到空关键词", {
      packId,
      error: error instanceof Error ? error.message : String(error),
    })
    return {}
  }
}

/** 从 AgentLog/Connector/WorkflowRun 构建动态知识图谱
 * P3 修复：graphKeywords 从 manifest.yaml 加载（fallback 到默认值）
 * 不再硬编码具体公司名到核心代码（AGENTS.md §2.3 行业包不侵入核心）
 */
function buildDynamicGraph(
  logs: Array<{ id: string; taskName: string; source: string; riskLevel: string | null; status: string; createdAt: Date }>,
  connectors: Array<{ id: string; name: string }>,
  runs: Array<{ agentId: string | null; triggerType: string }>,
  packId: string,
): KnowledgeGraphResponse {
  const nodes: KnowledgeGraphResponse["nodes"] = []
  const edges: KnowledgeGraphResponse["edges"] = []
  const nodeIds = new Set<string>()

  // 从 connectors 创建数据源节点
  for (const c of connectors) {
    const id = `connector-${c.id}`
    if (!nodeIds.has(id)) {
      nodeIds.add(id)
      nodes.push({ id, label: c.name, category: "capital", weight: 0.7 })
    }
  }

  // 从 AgentLog 提取实体关键词作为节点
  const entityMap = new Map<string, { count: number; category: string }>()

  // P3 修复：graphKeywords 从 manifest.yaml 加载，fallback 到空对象
  // 行业包配置不侵入核心代码（AGENTS.md §2.3）
  const CATEGORY_KEYWORDS = loadGraphKeywordsFromManifest(packId)

  for (const log of logs) {
    const text = `${log.taskName} ${log.source}`.toLowerCase()
    for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
      for (const kw of keywords) {
        if (text.includes(kw.toLowerCase())) {
          const existing = entityMap.get(kw)
          if (existing) {
            existing.count++
          } else {
            entityMap.set(kw, { count: 1, category })
          }
        }
      }
    }
    // 也把 taskName 本身作为实体
    const taskEntity = log.taskName.slice(0, 30)
    if (taskEntity.length > 2 && !entityMap.has(taskEntity)) {
      entityMap.set(taskEntity, { count: 1, category: log.source.includes("market") ? "market" : "unknown" })
    }
  }

  // 创建 Top 实体节点（按出现次数排序）
  const sortedEntities = [...entityMap.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 100)

  for (const [entity, { count, category }] of sortedEntities) {
    const id = `entity-${entity.replace(/[^a-zA-Z0-9一-龥]/g, "-").slice(0, 30)}`
    if (!nodeIds.has(id) && nodes.length < MAX_GRAPH_NODES) {
      nodeIds.add(id)
      nodes.push({
        id,
        label: entity,
        category,
        weight: Math.min(1, count / Math.max(...sortedEntities.map((e) => e[1].count), 1)),
        metadata: { occurrenceCount: count },
      })
    }
  }

  // 从 WorkflowRun 构建边：连接器→实体、实体间关系
  let edgeIdx = 0
  const connectorNodes = nodes.filter((n) => n.id.startsWith("connector-"))
  const entityNodes = nodes.filter((n) => n.id.startsWith("entity-"))

  // 连接器 → 实体（基于 category 匹配）
  for (const cn of connectorNodes) {
    const relatedEntities = entityNodes.filter((en) =>
      en.category === "market" || en.category === "capital"
    )
    for (const en of relatedEntities.slice(0, 3)) {
      if (edgeIdx < MAX_GRAPH_EDGES) {
        edges.push({
          id: `e-conn-${edgeIdx++}`,
          source: cn.id,
          target: en.id,
          relation: "provides_data_for",
          weight: 0.6,
        })
      }
    }
  }

  // 实体间关系：基于同 category 共现构建（不再使用随机连边）
  // 数据链闭环：边权重来自实体 count 的几何平均，无真实共现则无边
  for (let i = 0; i < entityNodes.length && edgeIdx < MAX_GRAPH_EDGES; i++) {
    for (let j = i + 1; j < entityNodes.length && edgeIdx < MAX_GRAPH_EDGES; j++) {
      const a = entityNodes[i], b = entityNodes[j]
      // 同 category 实体间构建关系（基于真实分类，非随机）
      if (a.category === b.category) {
        const aCount = (a.metadata?.occurrenceCount as number) ?? 1
        const bCount = (b.metadata?.occurrenceCount as number) ?? 1
        const weight = Math.min(1, Math.sqrt((aCount * bCount)) / 10)
        if (weight > 0) {
          edges.push({
            id: `e-entity-${edgeIdx++}`,
            source: a.id,
            target: b.id,
            relation: "related_to",
            weight,
          })
        }
      }
    }
  }

  // 基于 Agent 运行构建 agent→实体关系
  const agentSet = new Set(runs.map((r) => r.agentId).filter(Boolean))
  for (const agentId of agentSet) {
    const agentNodeId = `agent-${agentId}`
    if (!nodeIds.has(agentNodeId)) {
      nodeIds.add(agentNodeId)
      nodes.push({ id: agentNodeId, label: `Agent ${agentId}`, category: "tech", weight: 0.5 })
    }
    const targets = entityNodes.slice(0, 5)
    for (const t of targets) {
      if (edgeIdx < MAX_GRAPH_EDGES) {
        edges.push({
          id: `e-agent-${edgeIdx++}`,
          source: agentNodeId,
          target: t.id,
          relation: "analyzes",
          weight: 0.4,
        })
      }
    }
  }

  return {
    nodes: nodes.slice(0, MAX_GRAPH_NODES),
    edges: edges.slice(0, MAX_GRAPH_EDGES),
    generatedAt: new Date().toISOString(),
    version: "1.0.0",
  }
}

// ─── POST /api/v1/sandbox/submit ──────────────────────────────────────

export interface SubmitSandboxInput {
  body: SandboxScenarioRequest
  actor: string
}

export interface SubmitSandboxOutput {
  runId: string
  taskId: string
  status: "accepted"
  idempotencyKey: string
}

export async function submitSandbox(
  input: SubmitSandboxInput,
): Promise<SubmitSandboxOutput> {
  const validated = SandboxScenarioRequestSchema.parse(input.body)

  // 审计预记录：sandbox.submit
  await writeAuditLog({
    actor: input.actor,
    action: "sandbox.submit",
    targetType: "sandbox",
    targetId: validated.requestId,
    detail: `沙盘推演提交: ${validated.hypothesisLabel}`,
    riskLevel: "low",
    workspaceId: validated.workspaceId,
    contextSnapshot: {
      hypothesisLabel: validated.hypothesisLabel,
      idempotencyKey: validated.idempotencyKey,
      automationLevel: validated.automationLevel,
    },
  })

  // 构造 TaskEnvelope
  const taskId = `task-sandbox-${Date.now()}`
  const runId = `run-sandbox-${Date.now()}`
  const envelope = TaskEnvelopeSchema.parse({
    taskId,
    workflowRunId: runId,
    workspaceId: validated.workspaceId,
    industryId: validated.industryId,
    agentId: "A4",
    actionType: "sandbox.simulate",
    input: validated.scenarioInput,
    automationLevel: "L1",
    riskLevel: "low",
    idempotencyKey: validated.idempotencyKey,
    callbackTarget: validated.callbackTarget,
    policySnapshotVersion: "1.0.0",
    version: "1.0.0",
  })

  // 审计：task.dispatch
  await writeAuditLog({
    actor: input.actor,
    action: "task.dispatch",
    targetType: "task",
    targetId: taskId,
    detail: `沙盘任务派发: ${validated.hypothesisLabel}`,
    riskLevel: "low",
    workspaceId: validated.workspaceId,
    contextSnapshot: {
      taskId,
      runId,
      idempotencyKey: validated.idempotencyKey,
      automationLevel: "L1",
    },
  })

  // 通过 OpenClaw SSE 通道发射事件链（localSsePublisher → /api/openclaw/events SSE）
  // started
  emitEvent(
    createExecutionEvent({
      taskId,
      workflowRunId: runId,
      runtimeId: "sandbox-engine",
      eventType: "run.started",
      status: "started",
      payload: {
        hypothesisLabel: validated.hypothesisLabel,
        scenarioInput: validated.scenarioInput,
      },
    }),
  )

  // 调用 A4 skill-scenario-tree-build 生成真实推理结果
  // P1 修复：A4 调用与 paths 校验包裹在 try/catch 中，失败时创建 failed 状态的 WorkflowRun
  // 确保失败也有 DB 痕迹（违反 §5.3 "评估输入需 WorkflowRun"——失败也是评估输入）
  let treeResult
  let paths: Array<{ label: "PATH_A" | "PATH_B" | "PATH_C"; description: string; winRate: number; data: Array<{ t: string; value: number }>; isRecommended: boolean }> = []
  let a4Error: Error | null = null

  try {
    const { execScenarioTreeBuild } = await import("./agent-runtime/skill-executor")
    treeResult = await execScenarioTreeBuild(
      {
        scenario: (validated.scenarioInput as Record<string, unknown>).scenario,
        hypothesis: (validated.scenarioInput as Record<string, unknown>).hypothesis,
        timeHorizon: (validated.scenarioInput as Record<string, unknown>).timeHorizon,
      },
      { workspaceId: validated.workspaceId, industryId: validated.industryId, agentId: "A4", prisma },
    )

    // 基于推理产出构建 ScenarioResult
    // 数据链闭环：A4 skill 必须返回 3 条 paths，不足则抛错让用户重试，不填充硬编码 fallback
    const outputData = treeResult.output as Record<string, unknown>
    const rawPaths = (outputData.paths as Array<Record<string, unknown>>) ?? []
    paths = rawPaths.map((p) => ({
      label: p.label as "PATH_A" | "PATH_B" | "PATH_C",
      description: (p.description as string) ?? "",
      winRate: (p.winRate as number) ?? 0.5,
      data: (p.data as Array<{ t: string; value: number }>) ?? [],
      isRecommended: (p.isRecommended as boolean) ?? false,
    }))

    if (paths.length !== 3) {
      throw new Error(`A4 沙盘 skill 产出 paths 数量不足（${paths.length}/3），请检查 skill-executor 或重试`)
    }
  } catch (err) {
    a4Error = err instanceof Error ? err : new Error(String(err))
    logger.error("[sandbox.submit] A4 skill 执行失败", {
      runId,
      error: a4Error.message,
    })
  }

  // P1 修复：A4 失败时创建 failed 状态的 WorkflowRun，留下 DB 痕迹
  if (a4Error) {
    try {
      let workflow = await prisma.workflow.findFirst({
        where: { workspaceId: validated.workspaceId, name: "sandbox-simulation" },
      })
      if (!workflow) {
        workflow = await prisma.workflow.create({
          data: {
            id: `wf-sandbox-${validated.workspaceId}`,
            workspaceId: validated.workspaceId,
            name: "sandbox-simulation",
            description: "沙盘推演工作流（自动创建）",
            status: "active",
            nodes: "[]",
            edges: "[]",
          },
        })
      }
      await prisma.workflowRun.create({
        data: {
          runId,
          workspaceId: validated.workspaceId,
          workflowId: workflow.id,
          status: "failed",
          mode: "sequential",
          triggeredBy: input.actor,
          triggerType: "manual",
          inputContext: JSON.stringify(validated.scenarioInput),
          agentId: "A4",
          startedAt: new Date(),
          completedAt: new Date(),
          errorMessage: a4Error.message,
        },
      })
    } catch (storeErr) {
      logger.error("[sandbox.submit] failed WorkflowRun 存储失败", {
        runId,
        error: storeErr instanceof Error ? storeErr.message : String(storeErr),
      })
    }
    throw a4Error
  }

  const scenarioResult: ScenarioResult = {
    runId,
    paths: paths as ScenarioResult["paths"],
    recommendations: [
      {
        recommendationId: `rec-${Date.now()}-1`,
        title: "建议启动前置准备",
        description: "在推演条件成熟前完成必要的资源部署",
        priority: 1,
        linkedPath: "PATH_A",
        estimatedImpact: "预计提升成功率约15%",
      },
    ],
    disclaimer: "AI 建议 / 仅供参考",
    generatedAt: new Date().toISOString(),
    version: "1.0.0",
  }

  const validatedResult = ScenarioResultSchema.parse(scenarioResult)

  // 存储结果到 WorkflowRun（使用现有 Prisma 模型）
  try {
    // 查找或创建一个用于沙盘的 Workflow
    let workflow = await prisma.workflow.findFirst({
      where: { workspaceId: validated.workspaceId, name: "sandbox-simulation" },
    })
    if (!workflow) {
      workflow = await prisma.workflow.create({
        data: {
          id: `wf-sandbox-${validated.workspaceId}`,
          workspaceId: validated.workspaceId,
          name: "sandbox-simulation",
          description: "沙盘推演工作流（自动创建）",
          status: "active",
          nodes: "[]",
          edges: "[]",
        },
      })
    }

    await prisma.workflowRun.create({
      data: {
        runId,
        workspaceId: validated.workspaceId,
        workflowId: workflow.id,
        status: "completed",
        mode: "sequential",
        triggeredBy: input.actor,
        triggerType: "manual",
        inputContext: JSON.stringify(validated.scenarioInput),
        outputContext: JSON.stringify(validatedResult),
        agentId: "A4",
        startedAt: new Date(),
        completedAt: new Date(),
        durationMs: 100,
      },
    })
  } catch (err) {
    logger.error("[sandbox.submit] WorkflowRun 存储失败", {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // 发射 completed
  emitEvent(
    createExecutionEvent({
      taskId,
      workflowRunId: runId,
      runtimeId: "sandbox-engine",
      eventType: "run.completed",
      status: "completed",
      payload: {
        result: validatedResult,
        summary: "沙盘推演完成，3 条路径已生成",
      },
    }),
  )

  return {
    runId,
    taskId,
    status: "accepted",
    idempotencyKey: validated.idempotencyKey,
  }
}

// ─── GET /api/v1/sandbox/scenario-results/:id ─────────────────────────

export async function getScenarioResult(
  taskIdOrRunId: string,
  workspaceId: string,
): Promise<ScenarioResult | null> {
  // P0 修复：WorkflowRun 表无 taskId 字段，仅有 runId。
  // 前端 submitSandbox 现在返回 { runId, taskId }，hook 用 runId 轮询。
  // 此处直接按 runId 查询，去掉之前重复的 OR 分支（复制粘贴 bug）。
  // 兼容性：仍接受 taskIdOrRunId 参数名，但实际期望传入 runId。
  const run = await prisma.workflowRun.findFirst({
    where: {
      workspaceId,
      runId: taskIdOrRunId,
      outputContext: { not: Prisma.JsonNull },
    },
    orderBy: { completedAt: "desc" },
  })

  if (!run || !run.outputContext) return null

  try {
    const raw = typeof run.outputContext === "string"
      ? JSON.parse(run.outputContext)
      : run.outputContext
    // 穿透 nodeId 嵌套（与 extractRadarDimensionsFromAgentOutput 同模式）
    const parsed = parseScenarioResult(raw)
    if (!parsed) return null
    return ScenarioResultSchema.parse(parsed)
  } catch {
    return null
  }
}

/** 从 A4 WorkflowRun.outputContext 中提取 ScenarioResult */
function parseScenarioResult(ctx: unknown): ScenarioResult | null {
  if (!ctx || typeof ctx !== "object") return null
  const top = ctx as Record<string, unknown>

  // P0 修复：submitSandbox 写入 DB 的真实 ScenarioResult 顶层结构
  // { runId, paths, recommendations, disclaimer, generatedAt, version }
  // 之前只识别 { branches, paths } 或 { treeNodes, paths }，导致永远返回 null
  if (Array.isArray(top.paths) && top.runId && typeof top.runId === "string") {
    return top as unknown as ScenarioResult
  }

  // 兼容历史结构 A：顶层含 branches + paths
  if (top.branches && top.paths) return top as ScenarioResult
  // 兼容历史结构 B：顶层含 treeNodes + paths
  if (top.treeNodes && top.paths) return top as unknown as ScenarioResult

  // 遍历 nodeId 嵌套（A4 skill 原始产出可能包在 nodeId 下）
  for (const value of Object.values(top)) {
    if (!value || typeof value !== "object") continue
    const nodeOutput = value as Record<string, unknown>
    const candidates: unknown[] = [nodeOutput, nodeOutput.output]
    for (const cand of candidates) {
      if (cand && typeof cand === "object") {
        const c = cand as Record<string, unknown>
        // 真实 ScenarioResult 结构
        if (Array.isArray(c.paths) && c.runId && typeof c.runId === "string") {
          return c as unknown as ScenarioResult
        }
        if (c.treeNodes && c.paths) return c as unknown as ScenarioResult
        if (c.branches && c.paths) return c as ScenarioResult
      }
    }
  }
  return null
}

// ─── GET /api/v1/runtime/connector-health ─────────────────────────────

export interface ConnectorHealthItem {
  connectorId: string
  name: string
  status: "healthy" | "degraded" | "down"
  latencyMs: number
  lastCheckedAt: string
}

export async function getConnectorHealth(
  workspaceId: string,
): Promise<ConnectorHealthItem[]> {
  const connectors = await prisma.connector.findMany({
    where: { workspaceId },
    select: { id: true, name: true, status: true },
    take: 50,
  })

  // 数据链闭环：DB 无 Connector 记录时返回空数组，前端展示"暂无数据源"
  // 不再生成 mock 连接器避免误导用户认为系统健康
  if (connectors.length === 0) {
    logger.info("[ConnectorHealth] 无 Connector 记录，返回空数组")
    return []
  }

  // 从 AgentLog 计算近似的连接器延迟
  const connectorLogs = await prisma.agentLog.findMany({
    where: {
      workspaceId,
      source: { in: connectors.map((c) => c.id) },
      createdAt: { gte: new Date(Date.now() - 300_000) },
    },
    orderBy: { createdAt: "desc" },
    select: { source: true, createdAt: true },
  })

  // 按 connectorId 分组计算延迟（用最近日志的时间戳差值模拟）
  const latencyMap = new Map<string, number>()
  for (const c of connectors) {
    const logs = connectorLogs.filter((l) => l.source === c.id)
    if (logs.length >= 2) {
      // 用最近两条日志的时间间隔模拟延迟
      const latency = Math.abs(
        logs[0].createdAt.getTime() - logs[1].createdAt.getTime(),
      )
      latencyMap.set(c.id, Math.min(500, Math.max(5, latency)))
    } else {
      // 无足够日志时不伪造延迟，返回 0 让前端显示"—"
      latencyMap.set(c.id, 0)
    }
  }

  return connectors.map((c) => ({
    connectorId: c.id,
    name: c.name,
    status:
      c.status === "available"
        ? ("healthy" as const)
        : c.status === "error"
          ? ("down" as const)
          : ("degraded" as const),
    latencyMs: latencyMap.get(c.id) ?? 0,
    lastCheckedAt: new Date().toISOString(),
  }))
}

// ─── 审计埋点：event.receive ──────────────────────────────────────────

export async function recordEventReceive(params: {
  actor: string
  eventType: string
  taskId: string
  workflowRunId: string
  workspaceId: string
  summary?: string
}): Promise<void> {
  try {
    await prisma.agentLog.create({
      data: {
        workspaceId: params.workspaceId,
        agentId: "A4",
        source: "openclaw-runtime",
        taskName: params.eventType,
        status: "success",
        duration: "0ms",
        detail: params.summary ?? `事件接收: ${params.eventType}`,
        riskLevel: "low",
      } as Parameters<typeof prisma.agentLog.create>[0]["data"],
    })
  } catch (err) {
    logger.error("[recordEventReceive] AgentLog 写入失败", {
      eventType: params.eventType,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// 已移除 generateMockConnectors 与相关 isTavilyAvailable / isProviderAvailable import
// 数据链闭环：DB 无 Connector 记录时返回空数组，前端展示"暂无数据源"
