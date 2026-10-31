/**
 * 智能客服主脑路由服务（W3，2026-10-29 空间项目对外客服底座）
 *
 * 职责（对应用户需求三条硬约束）：
 * 1. 5 秒路由：客户消息进来，主脑（接待 Agent）在预算内判定最合适的一个子 Agent 应答
 *    ——轻量 LLM 分类（3s 超时护栏）+ 兜底（渠道绑定 Agent / 首个成员），确保永不超时阻塞；
 * 2. 满意度升级循环（用户拍板方案 A）：主脑分析客户「下一条消息」判定上一轮是否满意——
 *    不满意 #1 → 主脑亲自回答；#2 → 换一个子 Agent；#3 / 名单耗尽 → 立即转人工（pending）；
 * 3. 存档与学习：每轮写入 CsInteractionRecord（路由决策+判定+升级标记）；转人工时
 *    按 AGENTS.md §5 进化闭环生成 HarnessProposal（triggerReason=eval.engine.signal，
 *    24h 限流），进入「评估 → 提案 → 人工审批」治理通道（自动提案上限 L2）。
 *
 * 机密防护：路由/判定 prompt 均注入 getGovernanceClause；输出仅取结构化结论。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { callLlmText } from "@/lib/server/llm-provider"
import { selectModel } from "@/lib/server/model-router"
import { getGovernanceClause } from "@/lib/server/agents-md"

/** 单阶段 LLM 预算（5s 总承诺 → 单段 3s 硬顶） */
const ROUTE_STAGE_TIMEOUT_MS = 3_000
/** 连续不满意升级阈值：#1 主脑接管 / #2 换人 / ≥3 转人工 */
const ESCALATION_TAKEOVER_AT = 1
const ESCALATION_REROUTE_AT = 2
const ESCALATION_HUMAN_AT = 3

export type SatisfactionVerdict = "satisfied" | "new_question" | "dissatisfied"

export interface CsRouteDecision {
  /** 本轮应答 Agent（主脑亲答时 = 主脑自身） */
  agentId: string
  agentName: string
  /** 路由理由（存档用） */
  routerDecision: string
  /** 上一轮满意度判定（无上一轮为 null） */
  verdict: SatisfactionVerdict | null
  /** 是否立即转人工 */
  escalateToHuman: boolean
  /** 本会话累计不满意数（含本轮判定） */
  escalationCount: number
}

/** 带超时护栏的轻量文本调用（超时/失败返回 null，由调用方兜底） */
async function llmWithTimeout(input: {
  workspaceId: string
  systemPrompt: string
  userPrompt: string
  maxTokens?: number
}): Promise<string | null> {
  try {
    const routing = await selectModel({
      taskType: "chat",
      riskLevel: "low",
      estimatedTokens: 400,
      workspaceId: input.workspaceId,
    })
    const task = callLlmText({
      provider: routing.provider,
      model: routing.model,
      systemPrompt: input.systemPrompt,
      userPrompt: input.userPrompt,
      maxTokens: input.maxTokens ?? 300,
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ROUTE_STAGE_TIMEOUT_MS)
    })
    return await Promise.race([task.catch(() => null), timeout]).finally(() => clearTimeout(timer))
  } catch {
    return null
  }
}

/** 解析 LLM 输出的首个 JSON 对象（容错：容忍代码围栏/前后杂文） */
function parseFirstJson<T>(raw: string | null): T | null {
  if (!raw) return null
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    return JSON.parse(match[0]) as T
  } catch {
    return null
  }
}

export async function routeCustomerTurn(input: {
  projectId: string
  workspaceId: string
  conversationId: string
  customerMessage: string
  bindingAgentId: string | null
}): Promise<CsRouteDecision> {
  // 名单：本项目 AGENT 成员
  const members = await prisma.projectMember.findMany({
    where: { projectId: input.projectId, memberType: "AGENT", agentId: { not: null } },
    select: { agentId: true, agent: { select: { id: true, name: true, role: true, canDo: true } } },
    orderBy: { createdAt: "asc" },
  })
  const roster = members.map((m) => m.agent).filter((a): a is { id: string; name: string; role: string; canDo: string } => Boolean(a))
  const mainAgent = roster.find((a) => a.id === input.bindingAgentId) ?? roster[0] ?? null

  if (!mainAgent) {
    return { agentId: "", agentName: "", routerDecision: "无可用的智能体成员", verdict: null, escalateToHuman: true, escalationCount: 0 }
  }

  // 上一轮记录（满意度判定的对象）
  const prev = await prisma.csInteractionRecord.findFirst({
    where: { conversationId: input.conversationId },
    orderBy: { createdAt: "desc" },
    select: { routedAgentId: true, replyExcerpt: true, escalationCount: true },
  })
  let escalationCount = prev?.escalationCount ?? 0

  // ── 满意度判定（有上一轮应答才判定）──
  let verdict: SatisfactionVerdict | null = null
  if (prev?.replyExcerpt) {
    const governance = await getGovernanceClause()
    const raw = await llmWithTimeout({
      workspaceId: input.workspaceId,
      systemPrompt: `${governance}\n你是客服质检器。根据客户最新消息与上一轮客服回答，判定客户对上一轮回答的满意度。只输出 JSON：{"verdict":"satisfied"|"new_question"|"dissatisfied"}。新话题/追问细节=new_question；致谢/确认=satisfied；否定/抱怨/换说法重问/质疑=dissatisfied。`,
      userPrompt: `【上一轮客服回答（摘要）】\n${prev.replyExcerpt.slice(0, 600)}\n\n【客户最新消息】\n${input.customerMessage.slice(0, 800)}`,
    })
    const parsed = parseFirstJson<{ verdict?: string }>(raw)
    verdict = parsed?.verdict === "satisfied" || parsed?.verdict === "dissatisfied" ? parsed.verdict : "new_question"
  }

  // ── 升级决策（连续不满意阶梯）──
  if (verdict === "dissatisfied") {
    escalationCount += 1
    if (escalationCount >= ESCALATION_HUMAN_AT) {
      return {
        agentId: mainAgent.id,
        agentName: mainAgent.name,
        routerDecision: `连续 ${escalationCount} 轮不满意，立即转人工`,
        verdict,
        escalateToHuman: true,
        escalationCount,
      }
    }
    if (escalationCount === ESCALATION_TAKEOVER_AT) {
      return {
        agentId: mainAgent.id,
        agentName: mainAgent.name,
        routerDecision: "客户对子 Agent 回答不满意（第 1 轮），主脑亲自接管回答",
        verdict,
        escalateToHuman: false,
        escalationCount,
      }
    }
    // 第 2 轮：换一个子 Agent（排除上轮失败者）
    const alternative = roster.find((a) => a.id !== prev?.routedAgentId && a.id !== mainAgent.id) ?? roster.find((a) => a.id !== prev?.routedAgentId)
    if (alternative) {
      return {
        agentId: alternative.id,
        agentName: alternative.name,
        routerDecision: `第 2 轮不满意，改派 ${alternative.name} 应答`,
        verdict,
        escalateToHuman: false,
        escalationCount,
      }
    }
    return { agentId: mainAgent.id, agentName: mainAgent.name, routerDecision: "无其他可派子 Agent，主脑接管", verdict, escalateToHuman: false, escalationCount }
  }

  // ── 常规路由：主脑 5s 内选最合适的一个子 Agent ──
  const governance = await getGovernanceClause()
  const rosterText = roster
    .map((a) => {
      let canDo = ""
      try {
        const arr = JSON.parse(a.canDo || "[]")
        if (Array.isArray(arr)) canDo = arr.slice(0, 6).join("、")
      } catch {}
      return `- ${a.id} ${a.name}（${a.role || "成员"}${canDo ? `；擅长：${canDo}` : ""}）`
    })
    .join("\n")
  const raw = await llmWithTimeout({
    workspaceId: input.workspaceId,
    systemPrompt: `${governance}\n你是客服主脑调度器。根据客户消息从名单中选出最合适的一个 Agent 应答。只输出 JSON：{"agentId":"...","reason":"一句话理由"}。名单外不得选择。`,
    userPrompt: `【Agent 名单】\n${rosterText}\n\n【客户消息】\n${input.customerMessage.slice(0, 800)}`,
  })
  const parsed = parseFirstJson<{ agentId?: string; reason?: string }>(raw)
  const chosen = parsed?.agentId ? roster.find((a) => a.id === parsed.agentId) : null
  if (chosen) {
    return {
      agentId: chosen.id,
      agentName: chosen.name,
      routerDecision: `主脑路由：${parsed?.reason?.slice(0, 120) ?? "语义匹配"}`,
      verdict,
      escalateToHuman: false,
      escalationCount,
    }
  }
  // 兜底：路由 LLM 超时/不可用 → 渠道绑定 Agent / 首个成员（保证 5s 承诺不破）
  return {
    agentId: mainAgent.id,
    agentName: mainAgent.name,
    routerDecision: "主脑路由降级：使用默认接待 Agent",
    verdict,
    escalateToHuman: false,
    escalationCount,
  }
}

/** 学习信号（§5 进化闭环）：转人工时生成/刷新 HarnessProposal（24h 限流，fire-and-forget） */
export function emitCsLearningSignal(input: {
  workspaceId: string
  projectId: string
  conversationId: string
}): void {
  void (async () => {
    try {
      const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
      const recent = await prisma.harnessProposal.findFirst({
        where: {
          workspaceId: input.workspaceId,
          triggerReason: "eval.engine.signal",
          createdAt: { gte: dayAgo },
          signalSnapshot: { contains: `"cs_learning"` },
        },
        select: { id: true },
      })
      if (recent) return
      const stats = await prisma.csInteractionRecord.findMany({
        where: { workspaceId: input.workspaceId, projectId: input.projectId, satisfactionVerdict: { not: null } },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { routedAgentName: true, satisfactionVerdict: true },
      })
      const dissatisfied = stats.filter((s) => s.satisfactionVerdict === "dissatisfied")
      const byAgent = new Map<string, number>()
      for (const s of dissatisfied) byAgent.set(s.routedAgentName ?? "未知", (byAgent.get(s.routedAgentName ?? "未知") ?? 0) + 1)
      await prisma.harnessProposal.create({
        data: {
          proposalId: `HEP-${Date.now()}`,
          title: `客服自学习信号：项目客服转人工（不满意聚焦）`,
          severity: "medium",
          proposalType: "skill_binding",
          signalSnapshot: JSON.stringify({
            source: "cs_learning",
            kind: "cs_escalation_signal",
            projectId: input.projectId,
            conversationId: input.conversationId,
            dissatisfiedByAgent: Object.fromEntries(byAgent),
            sampledTurns: stats.length,
          }),
          workspaceId: input.workspaceId,
          triggeredBy: "auto",
          triggerReason: "eval.engine.signal",
          problemStatement: `对外智能客服出现转人工事件（近 50 轮中 ${dissatisfied.length} 轮判定不满意），需要复核客服 Agent 的技能绑定与知识覆盖`,
          evidence: dissatisfied.slice(0, 10).map((s, i) => ({ seq: i + 1, agent: s.routedAgentName ?? "未知", verdict: s.satisfactionVerdict })),
          proposedChange: {
            targetComponent: "skill_binding",
            description: "依据客服不满意聚集的 Agent，建议调整其技能绑定或补充对应知识包（由评估引擎细化）",
            riskLevel: "medium",
            automationLevel: "L2",
          },
          requiresHumanApproval: true,
          estimatedImpact: "客服满意度与转人工率",
          rollbackPlan: "提案驳回即不生效；已存档交互记录保留可追溯",
        },
        select: { id: true },
      })
      logger.info("[cs-router] 学习信号提案已生成（待人工审批）", { projectId: input.projectId, dissatisfied: dissatisfied.length })
    } catch (err) {
      logger.warn("[cs-router] 学习信号生成失败（不影响客服主链路）", { error: err instanceof Error ? err.message : String(err) })
    }
  })()
}
