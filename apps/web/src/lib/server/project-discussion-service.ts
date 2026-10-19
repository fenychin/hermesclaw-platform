/**
 * 项目讨论引擎（2026-10-15 多 Agent 群聊讨论 + 死亡螺旋防护）
 *
 * 十道闸（计划 §九，全部落地）：
 *  #1 无链式触发（结构性根除）：只有真人发起/推进讨论循环；agent 发言仅落库+推送，
 *     绝不作为其他 agent 的触发输入源——A→B→A 回环在结构上不存在。
 *  #2 轮次硬上限：MAX_DISCUSSION_ROUNDS，每轮每 agent 限 1 条发言。
 *  #3 顺序发言制：每轮由代码调度器按固定顺序串行调用，无并行抢占、无抢话接力。
 *  #4 会话级互斥：同一项目同时仅一个 running 讨论（DB partial unique index 保证）。
 *  #5 token 预算：DISCUSSION_TOKEN_BUDGET（按字符估算），耗尽强制收敛。
 *  #6 发言冷却：DISCUSSION_ROUND_COOLDOWN_MS 轮间冷却。
 *  #7 重复收敛检测：同一 agent 相邻轮次发言相似度超阈值或明确「无补充」→ 计入收敛；
 *     全员收敛则提前结束。
 *  #8 超时兜底：DISCUSSION_SESSION_TIMEOUT_MS；循环内自检 + cron 巡检双保险。
 *  #9 纪要收尾：收敛/超时/熔断均生成唯一「讨论纪要」消息作为结论出口，session 关闭并写审计。
 * #10 人工熔断：群主/发起人随时结束；参与 agent 数硬上限 DISCUSSION_MAX_AGENTS（复用
 *     kernel「>4 个 agent 需 L3 confirm」的治理卡点，引擎侧直接限 4 免审批依赖）。
 *
 * 推送：发言写 AgentMessage（契约已支持 broadcast）+ ConversationMessage（前端渲染投影），
 *      同时 emitEvent 广播 session.discussion.utterance 供 SSE 订阅方实时感知。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import { callLlmText, openChatStream } from "@/lib/server/llm-provider"
import { selectModel } from "@/lib/server/model-router"
import { getProjectContext } from "@/lib/server/project-context-service"
import { emitEvent } from "@orrix/agent-os/adapter"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import type { Prisma } from "@/generated/prisma-v3/client"

// ─── 闸位常量（顶层提取，禁止函数内硬编码） ────────────────────────────────
/** 闸#2：轮次硬上限 */
export const MAX_DISCUSSION_ROUNDS = 6
/** 闸#6：轮间冷却（ms） */
export const DISCUSSION_ROUND_COOLDOWN_MS = 2_000
/** 闸#8：会话超时（ms）—— 循环自检 + cron 巡检双保险 */
export const DISCUSSION_SESSION_TIMEOUT_MS = 15 * 60_000
/** 闸#5：讨论 token 总预算（含提示词，按内容字符数/3 估算） */
export const DISCUSSION_TOKEN_BUDGET = 60_000
/** 闸#10：参与智能体硬上限（对齐 kernel >4 需 L3 门禁的卡点） */
export const DISCUSSION_MAX_AGENTS = 4
/** 闸#7：相邻轮次同一 agent 发言相似度阈值（trigram Jaccard），超过判「无新信息」 */
export const CONVERGENCE_SIMILARITY_THRESHOLD = 0.82
/** 闸#7：收敛暗号（发言恰好为此内容时计入收敛） */
export const NO_NEW_INFO_PHRASE = "无补充"
/** 单次发言 maxTokens（2026-10-15 提至 2000：DeepSeek 推理模型会先消耗大量 token 思考，800 会导致正文为空被截断） */
export const DISCUSSION_UTTERANCE_MAX_TOKENS = 2000
/** 总结轮 maxTokens（2026-10-15 反馈修复：700 → 2000 → 8000。9422 字报告在 2000 处被截断——
 *  完整报告目标 1500-2500 字 + 结构化骨架，8000 token 保证绝不截断） */
export const DISCUSSION_SYNTHESIS_MAX_TOKENS = 8000
/** Queen 预备简报 maxTokens（2026-10-15 ruflo Queen 流水线移植：议题分解+专责分工） */
export const DISCUSSION_QUEEN_MAX_TOKENS = 1500
/** 共识投票单票 maxTokens（ruflo hive-mind_consensus 移植） */
export const DISCUSSION_VOTE_MAX_TOKENS = 1200
/** 讨论报告沉淀为项目记忆时的 source 标识（supersedes 作废式：新结论归档旧结论） */
export const DISCUSSION_MEMORY_SOURCE = "project-discussion"
/** 低共识阈值：平均认同度低于该值时标记「需群主裁决」 */
export const CONSENSUS_ALERT_THRESHOLD = 60

export type ContributionScores = Record<string, number[]>
export interface VoteResult {
  agentId: string
  agentName: string
  agreement: number | null
  points: string
}

export class DiscussionServiceError extends Error {
  constructor(public readonly httpStatus: number, message: string) {
    super(message)
    this.name = "DiscussionServiceError"
  }
}

// ─── 闸#7：trigram Jaccard 相似度（轻量字符串比对，不引入重模型） ────────────
function trigrams(text: string): Set<string> {
  const t = text.replace(/\s+/g, "").toLowerCase()
  const set = new Set<string>()
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3))
  if (t.length <= 2 && t.length > 0) set.add(t)
  return set
}

export function similarity(a: string, b: string): number {
  const sa = trigrams(a)
  const sb = trigrams(b)
  if (sa.size === 0 || sb.size === 0) return 0
  let inter = 0
  for (const g of sa) if (sb.has(g)) inter++
  return inter / (sa.size + sb.size - inter)
}

/** token 估算（CJK 场景按 字符数/3，已足够闸位精度） */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
}

/** 中文字符占比（语言守门用：弱指令遵循模型可能整段复述英文系统提示词） */
function cjkRatio(text: string): number {
  if (!text.length) return 0
  const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0
  return cjk / text.length
}

// ─── 蜂群协作辅助（2026-10-15 ruflo 机制移植：Queen 流水线 / 记忆沉淀 / 共识投票 / 信息素档案） ──

/**
 * 解析 Queen 预备简报（ruflo queen-coordinator analyzeTask/decompose 移植）。
 * 期望模型按【智能体名】专责视角 分段输出；按名字模糊匹配到参与者，未匹配段落丢弃。
 */
export function parseQueenBrief(
  raw: string,
  agents: Array<{ id: string; name: string }>,
): Record<string, string> {
  const focusByAgent: Record<string, string> = {}
  if (!raw) return focusByAgent
  // split 带捕获组产生 [前置, 名字1, 段1, 名字2, 段2, ...] 的交替结构（保留空串以维持奇偶对齐）
  const parts = raw.split(/【(.+?)】/)
  for (let i = 1; i < parts.length; i += 2) {
    const name = parts[i]?.trim()
    const text = (parts[i + 1] ?? "").trim()
    if (!name || !text) continue
    const agent = agents.find((a) => a.name === name || a.name.includes(name) || name.includes(a.name))
    if (agent && !focusByAgent[agent.id]) focusByAgent[agent.id] = text.slice(0, 400)
  }
  return focusByAgent
}

/** Queen 预备简报：发起后一次 LLM 调用生成议题分解 + 每个 agent 的差异化专责视角 */
async function buildQueenBrief(
  sessionRowId: string,
  workspaceId: string,
  topic: string,
  agents: Array<{ id: string; name: string; role: string }>,
  contextBrief: string,
  historyBlock: string,
): Promise<Record<string, string>> {
  if (agents.length < 2) return {}
  try {
    const decision = await selectModel({ taskType: "chat", riskLevel: "low", estimatedTokens: 2000, workspaceId })
    const raw = (await callLlmText({
      provider: decision.provider,
      model: decision.model,
      systemPrompt: `你是多智能体讨论的「Queen 协调者」。请为即将开始的讨论做议题分解与专责分工：把话题拆成 2-4 个关键子问题，为每个参与智能体分配互不重叠的专责视角。输出格式严格为多段：【智能体名】其专责视角与要点（60-120 字）。不要输出其他任何内容。全程中文。`,
      userPrompt: [
        `【讨论话题】\n${topic}`,
        `【参与智能体】\n${agents.map((a) => `- ${a.name}（岗位：${a.role || "协作成员"}）`).join("\n")}`,
        contextBrief ? `【项目资料摘要】\n${contextBrief.slice(0, 800)}` : "",
        historyBlock ? `【历史决议（既定前提）】\n${historyBlock.slice(0, 500)}` : "",
      ].filter(Boolean).join("\n\n"),
      maxTokens: DISCUSSION_QUEEN_MAX_TOKENS,
    })).trim()
    return parseQueenBrief(raw, agents)
  } catch (err) {
    logger.warn("[discussion] Queen 预备简报生成失败（跳过分工注入）", { workspaceId, error: err instanceof Error ? err.message : String(err) })
    return {}
  }
}

/** 历史决议检索：同项目最新一条有效的讨论报告记忆（ReasoningBank RETRIEVE 轻量版） */
export async function getLatestDiscussionMemory(workspaceId: string, projectId: string) {
  return prisma.memory.findFirst({
    where: { workspaceId, projectId, source: DISCUSSION_MEMORY_SOURCE, status: "active" },
    orderBy: { updatedAt: "desc" },
    select: { id: true, content: true, summary: true, updatedAt: true },
  })
}

/** 讨论结论沉淀为项目记忆（supersedes 作废式：新报告写入前，旧讨论报告一律归档——ruflo TieredMemory 思想） */
export async function persistConclusionMemory(
  workspaceId: string,
  projectId: string,
  topic: string,
  reportText: string,
  sessionId: string,
): Promise<void> {
  try {
    await prisma.memory.updateMany({
      where: { workspaceId, projectId, source: DISCUSSION_MEMORY_SOURCE, status: "active" },
      data: { status: "archived" },
    })
    await prisma.memory.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId,
        type: "mid",
        content: reportText,
        summary: `讨论报告：${topic.slice(0, 80)}`,
        source: DISCUSSION_MEMORY_SOURCE,
        projectId,
        confidence: 0.85,
        status: "active",
        tags: JSON.stringify([DISCUSSION_MEMORY_SOURCE, sessionId]),
      },
    })
  } catch (err) {
    logger.warn("[discussion] 讨论报告沉淀为项目记忆失败（不影响报告输出）", { sessionId, error: err instanceof Error ? err.message : String(err) })
  }
}

/** 解析共识投票输出（宽松：提取首个 JSON 对象；失败降级为原文截断） */
export function parseVote(raw: string): { agreement: number | null; points: string } {
  const m = raw.match(/\{[\s\S]*\}/)
  if (m) {
    try {
      const o = JSON.parse(m[0]) as { agreement?: unknown; points?: unknown }
      const a = Number(o.agreement)
      return {
        agreement: Number.isFinite(a) ? Math.max(0, Math.min(100, Math.round(a))) : null,
        points: String(o.points ?? "").slice(0, 100),
      }
    } catch { /* 降级 */ }
  }
  return { agreement: null, points: raw.slice(0, 100) }
}

/**
 * 共识投票（ruflo hive-mind_consensus 移植，去密码学化）：每个参与者对报告投出认同度与分歧点。
 * 横幅显示投票人思考流；返回逐票结果，由调用方聚合为共识度并落库。
 */
async function runConsensusVote(
  sessionRowId: string,
  sessionId: string,
  workspaceId: string,
  agents: Array<{ id: string; name: string; role?: string }>,
  modelsMap: ParticipantModelMap,
  reportText: string,
): Promise<VoteResult[]> {
  const votes: VoteResult[] = []
  for (const agent of agents) {
    try {
      await prisma.projectDiscussionSession.update({
        where: { id: sessionRowId },
        data: { currentSpeakerAgentId: agent.id },
      }).catch(() => {})
      const sys = [
        `你是讨论参与者「${agent.name}」（岗位：${agent.role || "协作成员"}），请对这份讨论报告做共识投票。`,
        `只输出一个 JSON 对象，禁止输出其他任何文字：{"agreement": <0-100 整数，你对报告的总体认同度>, "points": "<你最主要的一条分歧或保留意见，30 字内；无则写 无>"}`,
        `全程中文。`,
      ].join("\n")
      const user = `【讨论报告】\n${reportText.slice(0, 6000)}`
      let raw: string
      const assigned = modelsMap[agent.id]
      if (assigned) {
        raw = await streamThinkingOnce(sessionRowId, assigned.provider, assigned.model, sys, user, DISCUSSION_VOTE_MAX_TOKENS)
      } else {
        const decision = await selectModel({ taskType: "chat", riskLevel: "low", estimatedTokens: estimateTokens(user), workspaceId })
        raw = await streamThinkingOnce(sessionRowId, decision.provider, decision.model, sys, user, DISCUSSION_VOTE_MAX_TOKENS)
      }
      const parsed = parseVote(raw)
      votes.push({ agentId: agent.id, agentName: agent.name, agreement: parsed.agreement, points: parsed.points })
    } catch (err) {
      logger.warn("[discussion] 共识投票失败（记为弃权）", { sessionId, agentId: agent.id, error: err instanceof Error ? err.message : String(err) })
      votes.push({ agentId: agent.id, agentName: agent.name, agreement: null, points: "投票失败（弃权）" })
    } finally {
      await prisma.projectDiscussionSession.update({
        where: { id: sessionRowId },
        data: { currentSpeakerAgentId: null, currentThinking: null },
      }).catch(() => {})
    }
  }
  return votes
}

/** 聚合投票结果为可落库的报告附言 */
export function formatVoteSection(votes: VoteResult[]): string {
  const valid = votes.filter((v) => v.agreement !== null)
  const avg = valid.length ? Math.round(valid.reduce((s, v) => s + (v.agreement ?? 0), 0) / valid.length) : null
  const lines = votes.map((v) => `- ${v.agentName}：${v.agreement !== null ? `认同度 ${v.agreement}%` : "弃权"}${v.points && v.points !== "无" ? `｜${v.points}` : ""}`)
  const head = avg !== null
    ? `【共识投票】平均认同度 ${avg}%（${valid.length}/${votes.length} 票有效）${avg < CONSENSUS_ALERT_THRESHOLD ? " ⚠️ 共识度偏低，以下分歧需群主裁决" : ""}`
    : `【共识投票】${votes.length} 票全部弃权`
  return `${head}\n${lines.join("\n")}`
}

/** 讨论贡献 EMA 更新（ruflo APSC 信息素思想：跨讨论累积，驱动智能组队推荐） */
export async function updateMemberDiscussionStats(
  workspaceId: string,
  projectId: string,
  agents: Array<{ id: string }>,
  scores: ContributionScores,
): Promise<void> {
  for (const agent of agents) {
    const list = scores[agent.id]
    if (!list || list.length === 0) continue
    try {
      const avg = list.reduce((s, v) => s + v, 0) / list.length
      const member = await prisma.projectMember.findUnique({
        where: { projectId_agentId: { projectId, agentId: agent.id } },
        select: { id: true, discussionStats: true },
      })
      if (!member) continue
      let ema = avg
      let discussions = 1
      try {
        const prev = member.discussionStats ? (JSON.parse(member.discussionStats) as { ema?: number; discussions?: number }) : null
        if (prev && typeof prev.ema === "number") ema = 0.7 * prev.ema + 0.3 * avg
        if (prev && typeof prev.discussions === "number") discussions = prev.discussions + 1
      } catch { /* 损坏的档案按新建处理 */ }
      await prisma.projectMember.update({
        where: { id: member.id },
        data: { discussionStats: JSON.stringify({ ema: Math.round(ema * 100) / 100, discussions, updatedAt: new Date().toISOString() }) },
      })
    } catch (err) {
      logger.warn("[discussion] 贡献档案更新失败（非阻断）", { projectId, agentId: agent.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

/**
 * 流式调用 LLM 并把思考/草稿增量按 ~700ms 节流写入 session.currentThinking
 * （2026-10-15 反馈④：讨论进行中可实时展开查看每个 Agent 的动态思考过程，消除「卡死/已结束」误解）。
 * 优先展示 reasoning_content（思考型模型），无思考时展示正文草稿流；返回最终正文。
 */
async function streamThinkingOnce(
  sessionRowId: string,
  provider: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
): Promise<string> {
  let content = ""
  let reasoning = ""
  let lastFlush = 0
  const flushThinking = (force = false) => {
    const now = Date.now()
    if (!force && now - lastFlush < 700) return
    lastFlush = now
    const thinking = (reasoning || content || "").slice(-4000)
    void prisma.projectDiscussionSession.update({
      where: { id: sessionRowId },
      data: { currentThinking: thinking || null },
    }).catch(() => {})
  }
  try {
    await openChatStream(
      {
        provider: provider as Parameters<typeof callLlmText>[0]["provider"],
        model,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
        maxTokens,
      },
      (delta, isReasoning) => {
        if (isReasoning) reasoning += delta
        else content += delta
        flushThinking()
      },
    )
  } finally {
    // 结束/异常都落一次最终状态；发言落库后由调用方清空
    flushThinking(true)
  }
  return content.trim() || reasoning.trim()
}

// ─── 发起讨论 ──────────────────────────────────────────────────────────────
export interface StartDiscussionInput {
  topic: string
  participantAgentIds: string[]
  /** 各参与智能体的独立模型分配（2026-10-15：避免同模型输出同质化）；缺省时回退 selectModel 默认路由 */
  participantModels?: Record<string, { provider: string; model: string }>
  /** 质疑者（魔鬼代言人，2026-10-15 调研 MAD 对抗机制引入）：可选一名，专职挑战共识、找风险与反例 */
  devilAdvocateAgentId?: string
  startedBy: string
  startedByName?: string
  conversationId?: string
}

/**
 * 轮次议程（2026-10-15 调研 MAD「tit-for-tat + judge 介入」结构引入）：
 * 立场陈述 → 交叉回应 → 方案融合 → 查漏补缺，消除各轮同质发言。
 */
export function roundAgenda(round: number, maxRounds: number): string {
  if (round === 1) {
    return "【本轮议程：立场陈述】亮明你对话题的核心判断与关键依据，给出你建议的方案要点（含重要参数或前提条件）。"
  }
  if (round === 2) {
    return "【本轮议程：交叉回应】必须直接回应至少一位其他参与者的具体观点（点名引用其发言内容）：明确你认同什么、反对什么、为什么；并总结当前共识点与分歧点。"
  }
  if (round === 3) {
    return "【本轮议程：方案融合】基于前两轮交锋，提出融合各方优点的整合方案；明确说明你放弃什么、坚持什么、以及理由。"
  }
  return `【本轮议程：查漏补缺（第 ${round}/${maxRounds} 轮）】针对当前整合方案查漏补缺：风险与例外场景、执行细节、量化建议（能算的算，不能算的标「待确认」）；确无补充则只回复「${NO_NEW_INFO_PHRASE}」。`
}

/** callLlmText 实际支持的 provider（google/openai 走 stub，不纳入讨论模型池） */
const DISCUSSION_SUPPORTED_PROVIDERS = new Set(["anthropic", "deepseek", "minimax", "zai", "moonshot"])

export type ParticipantModelMap = Record<string, { provider: string; model: string }>

/** 校验并规范化模型分配：键必须在参与者内、provider 受支持、且 (provider, model) 组合不得重复（防同质化） */
function validateParticipantModels(
  participantAgentIds: string[],
  participantModels: StartDiscussionInput["participantModels"],
): ParticipantModelMap | undefined {
  if (!participantModels || Object.keys(participantModels).length === 0) return undefined
  const agentSet = new Set(participantAgentIds)
  const seenModels = new Set<string>()
  const normalized: ParticipantModelMap = {}
  for (const [agentId, entry] of Object.entries(participantModels)) {
    if (!agentSet.has(agentId)) throw new DiscussionServiceError(400, "模型分配包含了未参与讨论的智能体")
    const provider = String(entry?.provider || "").toLowerCase()
    const model = String(entry?.model || "").trim()
    if (!DISCUSSION_SUPPORTED_PROVIDERS.has(provider)) {
      throw new DiscussionServiceError(400, `不支持的模型提供方: ${provider || "(空)"}`)
    }
    if (!model) throw new DiscussionServiceError(400, "模型分配缺少模型名")
    const key = `${provider}::${model}`
    if (seenModels.has(key)) {
      throw new DiscussionServiceError(400, "多个智能体分配了相同模型——请为每个智能体分配不同模型，避免观点同质化")
    }
    seenModels.add(key)
    normalized[agentId] = { provider, model }
  }
  return normalized
}

export async function startDiscussion(
  projectId: string,
  workspaceId: string,
  input: StartDiscussionInput,
) {
  const topic = input.topic.trim()
  if (!topic) throw new DiscussionServiceError(400, "讨论话题不能为空")
  const agentIds = [...new Set(input.participantAgentIds)]
  if (agentIds.length < 1) throw new DiscussionServiceError(400, "至少选择 1 个参与讨论的智能体")
  // 闸#10：人数硬上限
  if (agentIds.length > DISCUSSION_MAX_AGENTS) {
    throw new DiscussionServiceError(400, `讨论参与智能体不能超过 ${DISCUSSION_MAX_AGENTS} 个`)
  }
  // 2026-10-15：独立模型分配校验（多样性强制）
  const participantModels = validateParticipantModels(agentIds, input.participantModels)
  // 2026-10-15 调研引入：质疑者必须是参与者
  let devilAdvocateAgentId: string | undefined
  if (input.devilAdvocateAgentId) {
    if (!agentIds.includes(input.devilAdvocateAgentId)) {
      throw new DiscussionServiceError(400, "质疑者必须是本次讨论的参与智能体")
    }
    devilAdvocateAgentId = input.devilAdvocateAgentId
  }

  // 参与者必须是本项目 AGENT 型成员（闸：未拉入项目的智能体不得参与，防越权上下文注入）
  const memberships = await prisma.projectMember.findMany({
    where: { projectId, workspaceId, memberType: "AGENT", agentId: { in: agentIds } },
    select: { agentId: true },
  })
  const memberSet = new Set(memberships.map((m) => m.agentId))
  const nonMembers = agentIds.filter((id) => !memberSet.has(id))
  if (nonMembers.length > 0) {
    throw new DiscussionServiceError(400, "存在未加入本项目的智能体，请先将其添加为项目成员")
  }

  // 会话载体：复用传入会话，或为讨论创建项目共享会话（自动出现在侧栏历史）
  let conversationId = input.conversationId ?? null
  if (!conversationId) {
    const conv = await prisma.conversation.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId,
        userId: input.startedBy,
        title: `讨论：${topic.slice(0, 40)}`,
        projectId,
      },
      select: { id: true },
    })
    conversationId = conv.id
  }

  const sessionId = `disc-${crypto.randomUUID()}`

  // 闸#4：partial unique index（ProjectDiscussionSession_project_running_key）
  // 保证同项目仅一个 running 会话；冲突时 P2002 → 409
  let session
  try {
    session = await prisma.projectDiscussionSession.create({
      data: {
        sessionId,
        projectId,
        workspaceId,
        topic,
        status: "running",
        maxRounds: MAX_DISCUSSION_ROUNDS,
        participantAgentIds: JSON.stringify(agentIds),
        participantModels: participantModels ? JSON.stringify(participantModels) : null,
        devilAdvocateAgentId: devilAdvocateAgentId ?? null,
        conversationId,
        startedBy: input.startedBy,
      },
    })
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      throw new DiscussionServiceError(409, "该项目已有进行中的讨论，请先结束后再发起新讨论")
    }
    throw err
  }

  // 话题作为发起人消息落入讨论会话（多发送者渲染：发起人头像+名字）
  await prisma.conversationMessage.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId,
      conversationId,
      role: "user",
      content: `[发起讨论] ${topic}`,
      senderUserId: input.startedBy,
      senderName: input.startedByName ?? null,
    },
  })

  void writeAuditLog({
    actor: input.startedByName ?? input.startedBy,
    action: AuditAction.PROJECT_DISCUSSION_STARTED,
    targetType: "project_discussion",
    targetId: sessionId,
    detail: `发起项目讨论: ${topic.slice(0, 80)}`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { projectId, conversationId, participantAgentIds: agentIds, maxRounds: MAX_DISCUSSION_ROUNDS },
  }).catch((err) => {
    logger.error("[discussion] started 审计写入失败", { sessionId, error: err instanceof Error ? err.message : String(err) })
  })

  // 闸#1：唯一入口——循环仅由真人 startDiscussion 这一次点火驱动
  void runDiscussion(session.id).catch((err) => {
    logger.error("[discussion] 讨论循环异常退出", { sessionId, error: err instanceof Error ? err.message : String(err) })
    void forceCloseSession(session.id, "failed", err instanceof Error ? err.message.slice(0, 200) : "内部错误").catch(() => {})
  })

  return { sessionId, conversationId, maxRounds: session.maxRounds, participants: agentIds }
}

// ─── 讨论循环（代码调度器，闸#3 顺序发言制） ─────────────────────────────────
async function runDiscussion(sessionRowId: string) {
  const session = await prisma.projectDiscussionSession.findUnique({ where: { id: sessionRowId } })
  if (!session || session.status !== "running") return

  const agentIds = JSON.parse(session.participantAgentIds || "[]") as string[]
  const agents = await prisma.agent.findMany({
    where: { id: { in: agentIds }, workspaceId: session.workspaceId },
    select: { id: true, name: true, role: true, canDo: true, cannotDo: true },
  })
  const agentMap = new Map(agents.map((a) => [a.id, a]))

  const project = await prisma.project.findUnique({
    where: { id: session.projectId },
    select: { id: true, name: true, instruction: { select: { content: true } } },
  })
  const projectInstruction = project?.instruction?.content?.slice(0, 600) ?? ""

  // 2026-10-15 反馈②：讨论前所有智能体必须先读项目配置与上下文（指令/文件/技能/优先链接）。
  // 开场构建一次共享简报，注入每条发言提示词；并落一条系统消息向群主明示注入范围（可审计）。
  let contextBrief = ""
  let contextStats = { hasInstruction: false, files: 0, skills: 0, links: 0 }
  try {
    const built = await buildProjectContextBrief(session.projectId, session.workspaceId)
    contextBrief = built.brief
    contextStats = built.stats
  } catch (err) {
    logger.warn("[discussion] 项目上下文简报构建失败（发言将缺少资料支撑）", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
  }
  if (session.conversationId) {
    await prisma.conversationMessage.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId: session.workspaceId,
        conversationId: session.conversationId,
        role: "assistant",
        content: contextBrief
          ? `[项目上下文已注入] 项目指令 ✓｜文件 ${contextStats.files} 份｜技能 ${contextStats.skills} 项｜优先链接 ${contextStats.links} 条——所有参与智能体发言将基于以上真实资料，资料未覆盖的信息须标注「待确认」。`
          : "[项目上下文注入失败] 本场讨论缺少项目资料支撑，发言中的事实性内容请谨慎采信。",
        senderName: "讨论系统",
      },
    })
  }

  // 2026-10-15 反馈①：各参与智能体的独立模型（避免同模型输出同质化）；缺省回退 selectModel 默认路由
  const modelsMap: ParticipantModelMap = (() => {
    try { return JSON.parse(session.participantModels || "{}") as ParticipantModelMap } catch { return {} }
  })()

  // ─── 蜂群升级 P1（2026-10-15 ruflo 机制移植）───
  // P1.4 历史决议预注入：同项目最近一场讨论的报告作为既定前提（ReasoningBank RETRIEVE 轻量版）
  let historyBlock = ""
  try {
    const prev = await getLatestDiscussionMemory(session.workspaceId, session.projectId)
    if (prev?.content) historyBlock = prev.content.slice(0, 1500)
  } catch (err) {
    logger.warn("[discussion] 历史决议检索失败（跳过注入）", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
  }
  if (historyBlock && session.conversationId) {
    await prisma.conversationMessage.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId: session.workspaceId,
        conversationId: session.conversationId,
        role: "assistant",
        content: `[历史决议已注入] 已载入上一次讨论的报告结论作为本场既定前提，请在此基础上深化而非重复论证。`,
        senderName: "讨论系统",
      },
    })
  }

  // P1.1 Queen 预备简报：议题分解 + 每个参与者的差异化专责视角（ruflo Queen 流水线移植）
  logger.info("[discussion] Queen 预备简报生成中", { sessionId: session.sessionId, agents: agentIds.length })
  const queenFocus = await buildQueenBrief(sessionRowId, session.workspaceId, session.topic, agents, contextBrief, historyBlock)

  // 贡献评分（P3.1 信息素档案的信号源）：每条发言按 结构/新颖/长度 三因子打分
  const contributionScores: ContributionScores = {}
  const scoreUtterance = (agentId: string, text: string, isRepeat: boolean): number => {
    const structured = /【(观点|质疑|依据|风险\/反例|最小安全方案|建议)】/.test(text) ? 0.4 : 0.1
    const novelty = isRepeat ? 0 : 0.4
    const len = text.length
    const fit = len >= 200 && len <= 1200 ? 0.2 : len > 1200 ? 0.1 : 0.05
    const s = structured + novelty + fit
    ;(contributionScores[agentId] ??= []).push(Math.round(s * 100) / 100)
    return s
  }

  // transcript: 最近发言窗口（agentId → content，供闸#7 相似度比对）
  const lastUtteranceByAgent = new Map<string, string>()
  let tokenBudgetUsed = 0
  let convergedAgents = new Set<string>()
  const startedAt = session.startedAt.getTime()

  /** 按智能体的独立模型调用 LLM；分配模型失败时回退默认路由（保障讨论不因单一模型故障中断）。
   *  2026-10-15 思考过程流式：改用 openChatStream，思考/草稿增量按 ~700ms 节流写 session.currentThinking，
   *  前端 2s 轮询即可看到动态滚动的思考过程（发言落库后清空）。 */
  const streamWithThinking = async (
    agentId: string | null,
    systemPrompt: string,
    userPrompt: string,
  ): Promise<string> => {
    const assigned = modelsMap[agentId ?? ""]
    if (assigned) {
      try {
        return await streamThinkingOnce(sessionRowId, assigned.provider, assigned.model, systemPrompt, userPrompt, DISCUSSION_UTTERANCE_MAX_TOKENS)
      } catch (err) {
        logger.warn("[discussion] 独立模型流式调用失败，回退默认路由", { agentId, model: assigned.model, error: err instanceof Error ? err.message : String(err) })
      }
    }
    const decision = await selectModel({
      taskType: "chat",
      riskLevel: "low",
      estimatedTokens: estimateTokens(systemPrompt + userPrompt),
      workspaceId: session.workspaceId,
    })
    return streamThinkingOnce(sessionRowId, decision.provider, decision.model, systemPrompt, userPrompt, DISCUSSION_UTTERANCE_MAX_TOKENS)
  }

  /** 发言完成/失败后清空实时思考状态 */
  const clearThinking = async () => {
    await prisma.projectDiscussionSession.update({
      where: { id: sessionRowId },
      data: { currentThinking: null },
    }).catch(() => {})
  }

  for (let round = 1; round <= session.maxRounds; round++) {
    // 闸#8：循环内超时自检
    if (Date.now() - startedAt > DISCUSSION_SESSION_TIMEOUT_MS) {
      await concludeWithSummary(session, agents, "timeout", "讨论超时，自动收敛", contributionScores)
      return
    }

    let roundHasNewInfo = false

    for (const agentId of agentIds) {
      // 每次发言前重读会话状态：人工熔断（aborted/concluded）立即退出（闸#10）
      const current = await prisma.projectDiscussionSession.findUnique({
        where: { id: sessionRowId },
        select: { status: true },
      })
      if (!current || current.status !== "running") return

      const agent = agentMap.get(agentId)
      if (!agent) continue

      // 闸#5：token 预算
      if (tokenBudgetUsed >= DISCUSSION_TOKEN_BUDGET) {
        await concludeWithSummary(session, agents, "concluded", "token 预算耗尽，自动收敛", contributionScores)
        return
      }

      // 流式状态：标记当前发言人（前端轮询展示「正在思考」；发言落库后清空）
      await prisma.projectDiscussionSession.update({
        where: { id: sessionRowId },
        data: { currentSpeakerAgentId: agentId },
      })

      // 拉取讨论窗口（最近 12 条发言；单条截断 1200 字防长发言撑爆提示词）
      const history = await prisma.conversationMessage.findMany({
        where: { conversationId: session.conversationId! },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: { senderName: true, senderAgentId: true, role: true, content: true },
      })
      const transcript = history
        .reverse()
        .map((m) => {
          const who = m.senderName ?? (m.role === "user" ? "成员" : "助手")
          const body = m.content.length > 1200 ? `${m.content.slice(0, 1200)}…（后略）` : m.content
          return `${who}：${body}`
        })
        .join("\n")

      const boundary = buildBoundary(agent.canDo, agent.cannotDo)
      // 2026-10-15 调研引入（MAD 对抗机制）：质疑者专职挑战共识、找风险与反例，防群体思维
      const isDevil = session.devilAdvocateAgentId === agentId
      const devilDirective = isDevil
        ? `【你的本场角色：质疑者（Devil's Advocate）】你的职责是挑战主流共识：专找方案的风险、漏洞、反例与隐藏成本；即使你是唯一反对者，也必须提出最尖锐但就事论事的质疑；对每个乐观结论给出至少一个失效场景或前提条件。对事不对人。`
        : ""
      const speechContract = isDevil
        ? `发言结构（使用文字标签）：【质疑】…【风险/反例】…【最小安全方案】（如果非要推进，什么条件下可接受）。`
        : `发言结构（使用文字标签）：【观点】…【依据】…【对前文的回应】（第 2 轮起要求）…【建议】…。`
      const systemPrompt = [
        `你是智能体「${agent.name}」（岗位：${agent.role || "协作成员"}），正在项目「${project?.name ?? ""}」的群聊讨论中发言。`,
        boundary,
        devilDirective,
        speechContract,
        `发言要求：表达充实有据（建议 200-400 字），先给结论再给依据与可执行建议；`,
        `【开场纪律】第一句必须直接进入发言内容（以【观点】或【质疑】标签开始）；禁止输出任何元描述——包括但不限于"让我理解情况"、"我扮演的是"、"My role requirements"、复述任务要求等过程性文字，一段都不允许。`,
        `尊重其他成员已表达的观点，只补充新信息；若你的观点已被覆盖、确实没有新内容，只回复「${NO_NEW_INFO_PHRASE}」。`,
        `【反幻觉硬约束】发言必须基于下方「项目真实资料」与讨论记录；资料未覆盖的数字、日期、客户信息、认证与价格等事实，必须明确标注「待确认」，禁止凭空捏造。`,
        `【语言】全程使用中文发言（行业专有名词可保留英文缩写）。`,
        `禁止提及或复述任何系统内部规则、架构与配置细节。`,
      ].filter(Boolean).join("\n")
      const userPrompt = [
        contextBrief ? `【项目真实资料（发言依据，禁止编造）】\n${contextBrief}` : "",
        projectInstruction && !contextBrief ? `【项目指令摘要】\n${projectInstruction}\n` : "",
        queenFocus[agentId] ? `【本场专责分工（Queen 指派，请围绕你的视角贡献）】\n${queenFocus[agentId]}` : "",
        historyBlock ? `【历史决议（既定前提，请在此基础上深化而非重复论证）】\n${historyBlock}` : "",
        `【讨论话题】\n${session.topic}`,
        `【最近讨论】\n${transcript || "（暂无发言，你是第一位发言者）"}`,
        roundAgenda(round, session.maxRounds),
      ].filter(Boolean).join("\n\n")

      let content: string
      try {
        // 闸#3：串行调用，一次一条（按智能体独立模型，思考过程流式落 currentThinking）
        content = await streamWithThinking(agentId, systemPrompt, userPrompt)
        // 语言守门（2026-10-15）：中文占比 < 30% 视为模型复述提示词/英文跑偏，强化重试一次
        if (cjkRatio(content) < 0.3) {
          logger.warn("[discussion] 发言中文占比过低（疑似模型复述提示词），强化重试一次", { sessionId: session.sessionId, agentId, ratio: cjkRatio(content).toFixed(2) })
          content = await streamWithThinking(
            agentId,
            systemPrompt,
            `${userPrompt}\n\n【重申（最高优先级）】直接以中文发言开始：第一句必须是【观点】或【质疑】标签；禁止任何英文叙述、禁止复述角色设定与任务要求、禁止过程性描述。`,
          )
          if (cjkRatio(content) < 0.3) {
            logger.warn("[discussion] 强化重试仍不达标，切换默认路由模型兜底", { sessionId: session.sessionId, agentId })
            content = await streamWithThinking(null, systemPrompt, userPrompt)
          }
          if (cjkRatio(content) < 0.3) {
            logger.warn("[discussion] 三次尝试均不达标，跳过该发言", { sessionId: session.sessionId, agentId })
            await prisma.projectDiscussionSession.update({
              where: { id: sessionRowId },
              data: { currentSpeakerAgentId: null },
            })
            await clearThinking()
            continue
          }
        }
      } catch (err) {
        logger.warn("[discussion] agent 发言失败（跳过该发言）", { sessionId: session.sessionId, agentId, error: err instanceof Error ? err.message : String(err) })
        await prisma.projectDiscussionSession.update({
          where: { id: sessionRowId },
          data: { currentSpeakerAgentId: null },
        })
        await clearThinking()
        continue
      }

      tokenBudgetUsed += estimateTokens(systemPrompt + userPrompt + content)

      // 流式状态：发言完成，清空当前发言人与实时思考
      await prisma.projectDiscussionSession.update({
        where: { id: sessionRowId },
        data: { currentSpeakerAgentId: null },
      })
      await clearThinking()

      // 闸#7：重复收敛检测
      const normalized = content.replace(/\s+/g, "")
      const prev = lastUtteranceByAgent.get(agentId)
      const isRepeat =
        normalized === NO_NEW_INFO_PHRASE ||
        (prev ? similarity(prev, normalized) >= CONVERGENCE_SIMILARITY_THRESHOLD : false)
      if (isRepeat) convergedAgents.add(agentId)
      else {
        convergedAgents.delete(agentId)
        roundHasNewInfo = true
      }
      lastUtteranceByAgent.set(agentId, normalized)

      // P3.1 贡献评分（结构/新颖/长度三因子，收敛时写入成员档案）
      scoreUtterance(agentId, content, isRepeat)

      await persistUtterance(session, agent, content, round, isDevil)
    }

    // 轮间状态推进
    await prisma.projectDiscussionSession.update({
      where: { id: sessionRowId },
      data: { roundCount: round, tokenBudgetUsed },
    })

    // 闸#7：全员收敛（无新信息）→ 提前结束
    if (agentIds.length > 0 && convergedAgents.size >= agentIds.length) {
      await concludeWithSummary(session, agents, "concluded", `第 ${round} 轮全员无新增信息，提前收敛`, contributionScores)
      return
    }
    // 全员全程零新信息防御（首轮即全重复的极端情况已由上方覆盖）
    if (!roundHasNewInfo && round >= 2) {
      await concludeWithSummary(session, agents, "concluded", `连续无新增信息，第 ${round} 轮收敛`, contributionScores)
      return
    }

    // 闸#6：轮间冷却（最后一轮不等）
    if (round < session.maxRounds) {
      await new Promise((r) => setTimeout(r, DISCUSSION_ROUND_COOLDOWN_MS))
    }
  }

  // 闸#2：轮次耗尽自然收敛
  await concludeWithSummary(session, agents, "concluded", `达到轮次上限（${session.maxRounds} 轮），自动收敛`, contributionScores)
}

function buildBoundary(canDoJson: string, cannotDoJson: string): string {
  const parse = (s: string) => {
    try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [] } catch { return [] }
  }
  const canDo = parse(canDoJson)
  const cannotDo = parse(cannotDoJson)
  const parts: string[] = []
  if (canDo.length) parts.push(`你可以做：${canDo.join("、")}。`)
  if (cannotDo.length) parts.push(`你不能做：${cannotDo.join("、")}；涉及这些内容时明确说明超出职责。`)
  return parts.join(" ")
}

/**
 * 项目上下文简报（2026-10-15 反馈②）：讨论开场构建一次，注入所有发言与总结的提示词。
 * 内容：项目指令 + 已解析文件（名称+摘要/正文节选）+ 绑定技能 + 优先链接，总量受控（约 4k 字符）。
 */
async function buildProjectContextBrief(
  projectId: string,
  workspaceId: string,
): Promise<{ brief: string; stats: { hasInstruction: boolean; files: number; skills: number; links: number } }> {
  const ctx = await getProjectContext(projectId, workspaceId)
  const parts: string[] = []
  let hasInstruction = false
  // 2026-10-15 反馈⑤（上下文扩容）：指令 1200 → 4000 字，文件 6×600 → 10×2000 字——
  // 资料齐备的项目应注入完整上下文，支撑完整报告输出
  if (ctx.instruction?.content) {
    hasInstruction = true
    parts.push(`【项目指令】\n${ctx.instruction.content.slice(0, 4000)}`)
  }
  const parsedFiles = (ctx.files || []).filter((f) => f.content).slice(0, 10)
  for (const f of parsedFiles) {
    parts.push(`【项目文件：${f.name}】\n${(f.content || "").slice(0, 2000)}`)
  }
  let skills = 0
  if (ctx.skills?.length) {
    skills = ctx.skills.length
    parts.push(`【项目可用技能】\n${ctx.skills.map((s) => `- ${s.name}${s.description ? `：${s.description.slice(0, 80)}` : ""}`).join("\n")}`)
  }
  let links = 0
  if (ctx.connections?.length) {
    links = ctx.connections.length
    parts.push(`【项目优先链接】\n${ctx.connections.map((c) => `- ${c.title}: ${c.url}`).join("\n")}`)
  }
  return {
    brief: parts.join("\n\n"),
    stats: { hasInstruction, files: parsedFiles.length, skills, links },
  }
}

/** 单条发言落库（AgentMessage + ConversationMessage 投影 + 事件广播；质疑者带角色徽标） */
async function persistUtterance(
  session: { id: string; sessionId: string; workspaceId: string; projectId: string; conversationId: string | null; devilAdvocateAgentId?: string | null },
  agent: { id: string; name: string },
  content: string,
  round: number,
  isDevil = false,
) {
  const now = new Date()
  const displayName = isDevil ? `${agent.name}·质疑` : agent.name
  await prisma.agentMessage.create({
    data: {
      messageId: `am-${crypto.randomUUID()}`,
      sessionId: session.sessionId,
      workspaceId: session.workspaceId,
      fromAgentId: agent.id,
      toAgentId: "*",
      fromRole: "sub-agent",
      messageType: "broadcast",
      payload: { round, content, isDevil } as Prisma.InputJsonValue,
      timestamp: now,
    },
  })
  const msg = await prisma.conversationMessage.create({
    data: {
      id: crypto.randomUUID(),
      workspaceId: session.workspaceId,
      conversationId: session.conversationId!,
      role: "assistant",
      content,
      senderAgentId: agent.id,
      senderName: displayName,
    },
  })
  await prisma.conversation.update({
    where: { id: session.conversationId! },
    data: { updatedAt: now },
  })
  // 实时推送（SSE 订阅方可感知；无订阅者时为内存 no-op）
  try {
    emitEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      taskId: session.sessionId,
      workflowRunId: session.sessionId,
      runtimeId: "project-discussion-engine",
      eventType: "session.utterance",
      status: "completed",
      timestamp: now.toISOString(),
      version: "1.0.0",
      payload: {
        projectId: session.projectId,
        conversationId: session.conversationId,
        discussionSessionId: session.sessionId,
        agentId: agent.id,
        agentName: agent.name,
        round,
        messageId: msg.id,
        contentPreview: content.slice(0, 120),
      },
    })
  } catch (err) {
    logger.warn("[discussion] 事件广播失败（不影响发言落库）", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
  }
}

// ─── 收敛/纪要（闸#9：唯一结论出口） ─────────────────────────────────────────
type SessionRow = Awaited<ReturnType<typeof prisma.projectDiscussionSession.findUnique>> & object

async function concludeWithSummary(
  session: SessionRow,
  agents: Array<{ id: string; name: string }>,
  status: "concluded" | "timeout",
  reason: string,
  contributionScores?: ContributionScores,
) {
  const transcriptRows = await prisma.conversationMessage.findMany({
    where: { conversationId: session.conversationId!, senderAgentId: { not: null } },
    orderBy: { createdAt: "asc" },
    select: { senderName: true, senderAgentId: true, content: true },
  })
  const agentNameById = new Map(agents.map((a) => [a.id, a.name]))
  const transcript = transcriptRows
    .map((m) => `${m.senderName ?? agentNameById.get(m.senderAgentId ?? "") ?? "智能体"}：${m.content}`)
    .join("\n")

  // 2026-10-15 反馈修复①：总结 Agent 兜底轮——由首位参与智能体担任「总结人」，
  // 基于全部讨论记录输出结构化综合结论（共识/分歧/最终专业建议/下一步清单）。
  // token 上限 700 → 2000，修复原纪要「输出已达长度上限被截断」问题。
  // 总结人使用其独立模型（2026-10-15 反馈①）；提示词同样注入项目真实资料（反幻觉）。
  const synthesizer = agents[0]
  const modelsMap: ParticipantModelMap = (() => {
    try { return JSON.parse((session as { participantModels?: string | null }).participantModels || "{}") as ParticipantModelMap } catch { return {} }
  })()
  let contextBrief = ""
  try {
    contextBrief = (await buildProjectContextBrief(session.projectId, session.workspaceId)).brief
  } catch (err) {
    logger.warn("[discussion] 总结轮项目简报构建失败（不影响纪要生成）", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
  }
  let summary = ""
  if (synthesizer) {
    const synthesisSystem = [
      `你是本次多智能体讨论的「总结人」（岗位：${synthesizer.name}）。讨论已结束，请基于全部讨论记录与项目真实资料，`,
      `输出一份**完整的讨论报告**（不是摘要）供群主直接存档与执行。结构固定为七节：`,
      `# 一、议题与背景：讨论话题、项目现状一句话概括；`,
      `# 二、信息缺口：若项目资料（指令/文件/数据）不足以支撑结论，逐条列出需要补充的资料清单；资料齐备则写「无」；`,
      `# 三、各方核心观点综述：按智能体分点归纳其核心主张（每人 2-4 条）；`,
      `# 四、共识：各方一致的核心判断（逐条）；`,
      `# 五、分歧与理由：尚未一致的点及各方依据；`,
      `# 六、综合专业建议（报告核心）：综合所有观点给出**明确、可执行、具体**的方案，分点详述（报价结构/交期/条款/风控等专业维度都要覆盖到位），不要罗列各方说法而是给出裁决后的最终方案；`,
      `# 七、下一步行动计划：4-6 条行动清单，每条含责任人与建议时限。`,
      `篇幅要求：正文 1200-2500 字，宁全勿缺；内容不足时按信息缺口展开说明需要什么资料才能细化。`,
      `【语言】全程使用中文（行业专有名词可保留英文缩写），禁止切换英文。`,
      `【反幻觉】资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。`,
      `禁止提及任何系统内部细节。`,
    ].join("\n")
    const synthesisUser = [
      contextBrief ? `【项目真实资料】\n${contextBrief}` : "",
      `【讨论话题】\n${session.topic}`,
      `【讨论记录】\n${transcript}`,
    ].filter(Boolean).join("\n\n")
    try {
      // 总结人思考过程同样流式可见（横幅显示「总结人 正在思考」）
      await prisma.projectDiscussionSession.update({
        where: { id: session.id },
        data: { currentSpeakerAgentId: synthesizer.id },
      }).catch(() => {})
      const assigned = modelsMap[synthesizer.id]
      if (assigned) {
        try {
          summary = await streamThinkingOnce(session.id, assigned.provider, assigned.model, synthesisSystem, synthesisUser, DISCUSSION_SYNTHESIS_MAX_TOKENS)
        } catch (err) {
          logger.warn("[discussion] 总结人独立模型失败，回退默认路由", { model: assigned.model, error: err instanceof Error ? err.message : String(err) })
        }
      }
      // 2026-10-15 补丁：过短输出（<200 字，疑似上游流提前中断）视为无效，用默认路由重生成一次
      if (!summary || summary.length < 200) {
        if (summary) logger.warn("[discussion] 总结输出过短（疑似流提前中断），默认路由重生成", { sessionId: session.sessionId, len: summary.length })
        const decision = await selectModel({
          taskType: "chat",
          riskLevel: "low",
          estimatedTokens: estimateTokens(synthesisUser),
          workspaceId: session.workspaceId,
        })
        summary = await streamThinkingOnce(session.id, decision.provider, decision.model, synthesisSystem, synthesisUser, DISCUSSION_SYNTHESIS_MAX_TOKENS)
      }
    } catch (err) {
      logger.warn("[discussion] 总结 Agent 发言失败，降级为调度器拼接纪要", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
      summary = ""
    } finally {
      await prisma.projectDiscussionSession.update({
        where: { id: session.id },
        data: { currentSpeakerAgentId: null, currentThinking: null },
      }).catch(() => {})
    }
  }

  // 兜底：总结 Agent 不可用或无参与者时，降级为调度器直接生成/拼接（闸#9 仍保证结论出口）
  if (!summary) {
    try {
      const decision = await selectModel({ taskType: "chat", riskLevel: "low", estimatedTokens: estimateTokens(transcript), workspaceId: session.workspaceId })
      summary = (await callLlmText({
        provider: decision.provider,
        model: decision.model,
        systemPrompt: "你是讨论主持人。请基于以下多智能体讨论记录，输出一份简洁的讨论纪要：共识、分歧、建议的下一步，总长不超过 400 字。禁止提及任何系统内部细节。",
        userPrompt: `【讨论话题】\n${session.topic}\n\n【讨论记录】\n${transcript}`,
        maxTokens: DISCUSSION_SYNTHESIS_MAX_TOKENS,
      })).trim()
    } catch (err) {
      logger.warn("[discussion] 纪要生成失败，降级拼接发言", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
      summary = transcriptRows.slice(-4).map((m) => `· ${m.senderName ?? "智能体"}：${m.content.slice(0, 80)}`).join("\n")
    }
  }

  const summaryText = `【讨论报告】${reason}\n\n${summary}`
  if (session.conversationId) {
    await prisma.conversationMessage.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId: session.workspaceId,
        conversationId: session.conversationId,
        role: "assistant",
        content: summaryText,
        senderAgentId: synthesizer?.id ?? null,
        senderName: synthesizer ? `${synthesizer.name}·总结` : "讨论纪要",
      },
    })
    await prisma.conversation.update({
      where: { id: session.conversationId },
      data: { updatedAt: new Date() },
    })
  }

  // ─── 蜂群升级（2026-10-15 ruflo 机制移植）───
  // P1.3 结论沉淀为项目记忆（supersedes：旧报告自动归档），后续聊天/讨论可检索
  await persistConclusionMemory(session.workspaceId, session.projectId, session.topic, summaryText, session.sessionId)

  // P2 共识投票：每个参与者对报告投认同度与分歧点；低共识标记「需群主裁决」
  if (agents.length > 0) {
    const votes = await runConsensusVote(session.id, session.sessionId, session.workspaceId, agents, modelsMap, summaryText)
    if (session.conversationId) {
      await prisma.conversationMessage.create({
        data: {
          id: crypto.randomUUID(),
          workspaceId: session.workspaceId,
          conversationId: session.conversationId,
          role: "assistant",
          content: formatVoteSection(votes),
          senderName: "共识投票",
        },
      })
      await prisma.conversation.update({
        where: { id: session.conversationId },
        data: { updatedAt: new Date() },
      })
    }
  }

  // P3.1 贡献档案 EMA 更新（ruflo APSC 信息素：跨讨论累积，驱动智能组队推荐）
  if (contributionScores) {
    await updateMemberDiscussionStats(session.workspaceId, session.projectId, agents, contributionScores)
  }

  await forceCloseSession(session.id, status, reason, summaryText)
}

/** 关闭会话 + 审计（幂等：仅 running 可关闭） */
export async function forceCloseSession(
  sessionRowId: string,
  status: "concluded" | "timeout" | "aborted" | "failed",
  endReason: string,
  conclusionSummary?: string,
) {
  const updated = await prisma.projectDiscussionSession.updateMany({
    where: { id: sessionRowId, status: "running" },
    data: { status, endReason, conclusionSummary: conclusionSummary ?? null, concludedAt: new Date(), currentSpeakerAgentId: null },
  })
  if (updated.count === 0) return // 已关闭，幂等短路
  const session = await prisma.projectDiscussionSession.findUnique({ where: { id: sessionRowId } })
  if (!session) return
  const action =
    status === "aborted" ? AuditAction.PROJECT_DISCUSSION_ABORTED : AuditAction.PROJECT_DISCUSSION_CONCLUDED
  void writeAuditLog({
    actor: "system",
    action,
    targetType: "project_discussion",
    targetId: session.sessionId,
    detail: `讨论结束（${status}）: ${endReason}`,
    riskLevel: status === "aborted" ? "medium" : "low",
    workspaceId: session.workspaceId,
    contextSnapshot: { projectId: session.projectId, roundCount: session.roundCount, tokenBudgetUsed: session.tokenBudgetUsed, endReason },
  }).catch((err) => {
    logger.error("[discussion] 结束审计写入失败", { sessionId: session.sessionId, error: err instanceof Error ? err.message : String(err) })
  })
}

// ─── 人工熔断（闸#10：群主或发起人） ─────────────────────────────────────────
export async function abortDiscussion(
  projectId: string,
  workspaceId: string,
  sessionId: string,
  actor: { userId: string; projectRole: string | null },
) {
  const session = await prisma.projectDiscussionSession.findFirst({
    where: { sessionId, projectId, workspaceId },
  })
  if (!session) throw new DiscussionServiceError(404, "讨论会话不存在")
  const isAdminBypass = actor.projectRole === null
  if (!isAdminBypass && actor.projectRole !== "OWNER" && session.startedBy !== actor.userId) {
    throw new DiscussionServiceError(403, "仅群主或发起人可结束讨论")
  }
  await forceCloseSession(session.id, "aborted", "人工结束讨论")
  return { ok: true }
}

// ─── 真人插话（2026-10-18 M2：讨论进行中真人成员发言） ────────────────────────
/**
 * 讨论进行中真人成员向讨论会话插话：
 * - 写入讨论 conversation（senderUserId + senderName 多发送者投影）
 * - 讨论引擎每个发言人回合前读取会话最近 12 条消息（runDiscussion L694-707），
 *   真人插话自动进入下一个发言智能体的上下文并得到回应 —— 引擎零改动即插话生效
 * - 当前正在流式发言的智能体不受打断（无 mid-flight prompt 注入），
 *   插话影响的是本回合之后的发言人/轮次
 * - 审计走既有 AuditAction.CONVERSATION_MESSAGE（§6.2.1 已注册，不新增动作）
 */
export async function interjectDiscussionMessage(
  projectId: string,
  workspaceId: string,
  sessionId: string,
  input: { content: string; sender: { userId: string; name: string } },
) {
  const content = input.content.trim()
  if (!content) throw new DiscussionServiceError(400, "插话内容不能为空")
  if (content.length > 4000) throw new DiscussionServiceError(400, "插话内容过长（上限 4000 字符）")

  const session = await prisma.projectDiscussionSession.findFirst({
    where: { sessionId, projectId, workspaceId },
    select: { id: true, sessionId: true, status: true, conversationId: true },
  })
  if (!session) throw new DiscussionServiceError(404, "讨论会话不存在")
  if (session.status !== "running") throw new DiscussionServiceError(409, "讨论已结束，无法插话")
  if (!session.conversationId) throw new DiscussionServiceError(500, "讨论会话缺少消息载体")

  const messageId = crypto.randomUUID()
  const now = new Date()
  await prisma.conversationMessage.create({
    data: {
      id: messageId,
      workspaceId,
      conversationId: session.conversationId,
      role: "user",
      content,
      senderUserId: input.sender.userId,
      senderName: input.sender.name,
    },
  })
  await prisma.conversation.update({
    where: { id: session.conversationId },
    data: { updatedAt: now },
  })

  void writeAuditLog({
    actor: input.sender.name || input.sender.userId,
    action: AuditAction.CONVERSATION_MESSAGE,
    targetType: "conversation",
    targetId: session.conversationId,
    detail: `讨论插话（${content.slice(0, 60)}）`,
    riskLevel: "low",
    workspaceId,
    contextSnapshot: { projectId, sessionId, messageId, kind: "discussion-interjection" },
  }).catch(() => {})

  logger.info("[discussion] 真人插话", {
    sessionId: session.sessionId,
    conversationId: session.conversationId,
    senderUserId: input.sender.userId,
  })
  return { messageId, conversationId: session.conversationId }
}


// ─── 状态查询（前端轮询） ────────────────────────────────────────────────────
export async function getDiscussionState(projectId: string, workspaceId: string) {
  const session = await prisma.projectDiscussionSession.findFirst({
    where: { projectId, workspaceId },
    orderBy: { startedAt: "desc" },
  })
  if (!session) return { session: null, messages: [] }
  const messages = session.conversationId
    ? await prisma.conversationMessage.findMany({
        where: { conversationId: session.conversationId, createdAt: { gte: session.startedAt } },
        orderBy: { createdAt: "asc" },
        select: { id: true, role: true, content: true, senderUserId: true, senderAgentId: true, senderName: true, createdAt: true },
      })
    : []
  return {
    session: {
      sessionId: session.sessionId,
      topic: session.topic,
      status: session.status,
      roundCount: session.roundCount,
      maxRounds: session.maxRounds,
      participantAgentIds: JSON.parse(session.participantAgentIds || "[]") as string[],
      conversationId: session.conversationId,
      startedBy: session.startedBy,
      startedAt: session.startedAt.toISOString(),
      endReason: session.endReason,
      currentSpeakerAgentId: session.currentSpeakerAgentId,
      currentThinking: session.currentThinking,
      devilAdvocateAgentId: session.devilAdvocateAgentId,
      participantModels: (() => {
        try { return JSON.parse(session.participantModels || "{}") as ParticipantModelMap } catch { return {} }
      })(),
    },
    messages,
  }
}

/** cron 巡检（闸#8 第二道保险）：关闭超时 running 会话 */
export async function sweepTimeoutDiscussions() {
  const deadline = new Date(Date.now() - DISCUSSION_SESSION_TIMEOUT_MS)
  const overdue = await prisma.projectDiscussionSession.findMany({
    where: { status: "running", startedAt: { lt: deadline } },
    select: { id: true, sessionId: true, workspaceId: true },
  })
  for (const s of overdue) {
    await forceCloseSession(s.id, "timeout", "cron 巡检：讨论超时强制收敛")
  }
  return { swept: overdue.length }
}

/** 审计 actor（测试桩用） */
export async function currentActor(): Promise<string> {
  return actorFromSession()
}
