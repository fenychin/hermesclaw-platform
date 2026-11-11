/**
 * 用户意见反馈服务层
 * —— LLM 介入识别反馈意图 + 引导式澄清 + DB 持久化
 * —— 仅管理员可查询反馈列表（RBAC 在 API 路由层强制）
 */
import { prisma } from "@/lib/prisma"
import { callLlmText, resolveLlmProvider } from "@/lib/server/llm-provider"
import { parseJsonLoose } from "@/lib/server/harness-llm"
import { logger } from "@/lib/logger"

// ---- 类型定义 ----

export interface FeedbackAnalysis {
  /** 识别的反馈意图 */
  intent: "bug" | "feature" | "question" | "complaint" | "other"
  /** 澄清后的描述（供用户确认） */
  clarifiedContent: string
  /** 描述是否已足够清晰 */
  isClear: boolean
  /** 需要用户补充的问题（描述不清晰时） */
  clarifyingQuestions: string[]
  /** 意图标签的中文说明 */
  intentLabel: string
}

export interface SubmitFeedbackInput {
  rawContent: string
  clarifiedContent: string
  intent: string
  llmAnalysis: FeedbackAnalysis | null
  userId: string
  workspaceId: string
}

// ---- LLM 系统提示 ----

const FEEDBACK_ANALYSIS_SYSTEM_PROMPT = `你是一个用户反馈分析助手。你的任务是分析用户提交的反馈文本，识别反馈意图并帮助澄清描述。

请按以下规则输出严格的 JSON（不要包含任何其他文本）：

{
  "intent": "bug | feature | question | complaint | other",
  "clarifiedContent": "重新组织的清晰描述（第一人称，保留用户原意，补充缺失的关键信息）",
  "isClear": true | false,
  "clarifyingQuestions": ["需要用户补充的问题1", "问题2"],
  "intentLabel": "意图中文标签"
}

意图分类标准：
- bug：报告功能异常、错误、不符合预期的行为
- feature：提出新功能需求或改进建议
- question：询问使用方法、功能疑问
- complaint：对体验、性能、设计的不满
- other：无法归类的其他反馈

clarifiedContent 规则：
- 如果用户描述已清晰，直接整理为结构化描述（包含：现象/期望/环境 三个维度中已有的信息）
- 如果描述模糊，基于现有信息做合理推断补全，并在 clarifyingQuestions 中列出缺失的关键信息
- 始终使用第一人称（"我遇到..."而不是"用户遇到..."）

isClear 判断标准：
- true：包含具体现象 + 触发条件（或期望结果）中的至少两项
- false：只有笼统描述（如"不好用""有问题"）无具体细节

clarifyingQuestions 规则：
- isClear=true 时返回空数组 []
- isClear=false 时返回 1-3 个最关键的待补充问题
- 每个问题简洁明了，一次只问一个维度

禁止输出任何感谢用语、寒暄语。只输出 JSON。`

// ---- 核心函数 ----

/**
 * 调用 LLM 分析用户反馈文本
 * —— 识别意图 + 澄清描述 + 判断清晰度
 */
export async function analyzeFeedback(rawContent: string): Promise<FeedbackAnalysis> {
  const trimmed = rawContent.trim()
  if (!trimmed) {
    throw new Error("反馈内容不能为空")
  }
  if (trimmed.length > 2000) {
    throw new Error("反馈内容过长，请控制在 2000 字以内")
  }

  try {
    const { provider, model } = resolveLlmProvider()
    const raw = await callLlmText({
      provider,
      model,
      systemPrompt: FEEDBACK_ANALYSIS_SYSTEM_PROMPT,
      userPrompt: `请分析以下用户反馈文本：\n\n${trimmed}`,
      maxTokens: 1024,
    })

    const parsed = parseJsonLoose(raw) as Partial<FeedbackAnalysis>
    return normalizeAnalysis(parsed, trimmed)
  } catch (error) {
    logger.error("[feedback-service] LLM 分析失败，回退为基础分析", {
      error: error instanceof Error ? error.message : "未知错误",
    })
    // LLM 不可用时回退：直接使用原始文本，标记为 other
    return {
      intent: "other",
      clarifiedContent: trimmed,
      isClear: true,
      clarifyingQuestions: [],
      intentLabel: "待分类",
    }
  }
}

/** 归一化 LLM 返回的分析结果 */
function normalizeAnalysis(
  parsed: Partial<FeedbackAnalysis>,
  fallback: string,
): FeedbackAnalysis {
  const validIntents = ["bug", "feature", "question", "complaint", "other"] as const
  const intent = parsed.intent && validIntents.includes(parsed.intent)
    ? parsed.intent
    : "other"

  const intentLabels: Record<string, string> = {
    bug: "问题报告",
    feature: "功能建议",
    question: "使用疑问",
    complaint: "体验反馈",
    other: "待分类",
  }

  return {
    intent,
    clarifiedContent: typeof parsed.clarifiedContent === "string" && parsed.clarifiedContent.trim()
      ? parsed.clarifiedContent.trim()
      : fallback,
    isClear: typeof parsed.isClear === "boolean" ? parsed.isClear : true,
    clarifyingQuestions: Array.isArray(parsed.clarifyingQuestions)
      ? parsed.clarifyingQuestions.filter((q): q is string => typeof q === "string" && q.trim().length > 0).slice(0, 3)
      : [],
    intentLabel: parsed.intentLabel || intentLabels[intent],
  }
}

/**
 * 持久化用户反馈到数据库
 */
export async function submitFeedback(input: SubmitFeedbackInput): Promise<{ feedbackId: string }> {
  const record = await prisma.feedbackRecord.create({
    data: {
      userId: input.userId,
      workspaceId: input.workspaceId,
      intent: input.intent,
      rawContent: input.rawContent,
      clarifiedContent: input.clarifiedContent,
      ...(input.llmAnalysis ? { llmAnalysis: { ...input.llmAnalysis } } : {}),
      status: "new",
    },
    select: { feedbackId: true },
  })
  return { feedbackId: record.feedbackId }
}

/**
 * 查询反馈列表（仅管理员调用）
 * —— 按 workspaceId 隔离，按创建时间倒序
 */
export async function listFeedback(
  workspaceId: string,
  options?: {
    status?: string
    intent?: string
    /** 来源过滤：user（用户手动）| config_doctor（配置医生自动回流） */
    source?: string
    limit?: number
    offset?: number
  },
): Promise<{ items: FeedbackListItem[]; total: number }> {
  const where = {
    workspaceId,
    ...(options?.status && options.status !== "all" ? { status: options.status } : {}),
    ...(options?.intent && options.intent !== "all" ? { intent: options.intent } : {}),
    ...(options?.source && options.source !== "all" ? { source: options.source } : {}),
  }

  const limit = Math.min(options?.limit ?? 50, 100)
  const offset = options?.offset ?? 0

  const [records, total] = await Promise.all([
    prisma.feedbackRecord.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
      select: {
        feedbackId: true,
        userId: true,
        intent: true,
        rawContent: true,
        clarifiedContent: true,
        status: true,
        source: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.feedbackRecord.count({ where }),
  ])

  // 批量查询用户名（避免 N+1）
  const userIds = [...new Set(records.map((r) => r.userId))]
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true, email: true },
  })
  const userMap = new Map(users.map((u) => [u.id, u]))

  return {
    items: records.map((r) => ({
      ...r,
      userName: userMap.get(r.userId)?.name ?? "未知用户",
      userEmail: userMap.get(r.userId)?.email ?? "",
    })),
    total,
  }
}

export interface FeedbackListItem {
  feedbackId: string
  userId: string
  userName: string
  userEmail: string
  intent: string
  /** 来源：user | config_doctor */
  source?: string
  rawContent: string
  clarifiedContent: string
  status: string
  createdAt: Date
  updatedAt: Date
}

/**
 * 更新反馈状态（管理员操作）
 */
export async function updateFeedbackStatus(
  feedbackId: string,
  workspaceId: string,
  status: string,
): Promise<void> {
  await prisma.feedbackRecord.updateMany({
    where: { feedbackId, workspaceId },
    data: { status },
  })
}
