/**
 * P2：IM 对话回合核心服务（runChatTurn）
 *
 * —— 把「IM 入站文本 → Agent 回复 → 会话落库」收敛为一个可独立调用的闭环，
 *    供 IM 异步消费器（chat-turn-consumer）在 webhook 快速 ACK 之后执行。
 *
 * 与 Web 端 handleChatPost 的关系：
 * - Web 端走 SSE 流式 + 双速路由 + 上下文胶囊等浏览器专属链路，不直接适用于 IM；
 * - 本服务复用其最小依赖集：selectModel 模型路由 / openChatStream 流式调用 /
 *   loadIndustryPrompt + getGovernanceClause 系统提示词 / withLlmUsageContext 用量归属。
 * - 历史消息从 DB 加载（与 Web 端共享同一 Conversation 记录），IM 与网页对话上下文互通。
 * - 记忆互通（「同一大脑」统一）：回合前 retrieveMemoryContext 注入记忆上下文，
 *   回合后 writeChatMemory 沉淀本回合；记忆按 workspaceId 全量共享，与 Web 端同源同池。
 * - 人格统一：解析 workspace 智能体并注入与 Web 端逐字一致的 AGENT_BOUNDARY。
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { auditedWrite } from "@/lib/server/audited-write"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { selectModel } from "@/lib/server/model-router"
import { openChatStream, type StreamMessage } from "@/lib/server/llm-provider"
import { withLlmUsageContext } from "@/lib/server/llm-usage-context"
import { loadIndustryPrompt } from "@orrix/agent-os/sdk"
import { getGovernanceClause } from "@/lib/server/agents-md"
import {
  extractAutomationJson,
  isScheduleConfirmation,
  extractAutomationViaLLM,
} from "@/lib/server/chat/automation-extractor"
import { parseJsonField } from "@/lib/api-utils"
import {
  retrieveMemoryContext,
  writeChatMemory,
} from "@/lib/server/chat-memory-service"
import { checkConfidentialLeak } from "@/lib/server/confidential-output-filter"
import { scanRestrictedValues } from "@/lib/server/context-security/restricted-blocklist"

/** 参与 LLM 上下文的最近历史消息条数（user+assistant 合计） */
const IM_HISTORY_LIMIT = 20
/** 单回合回复最大生成 token 数 */
const IM_MAX_TOKENS = 2048
/** IM 渠道行业提示词 key（ORRIX 身份 prompt 文件名，行业包内 prompts/hermes.md） */
const IM_PROMPT_KEY = "hermes"
/**
 * 无已安装行业包时的回退包 id。
 * industry-packs/default 并不存在，此时 loadIndustryPrompt 命中 ENOENT 返回 null，
 * 即"无行业人格"，与 Web 端在未装包 workspace 下的行为一致（不报错、不阻断）。
 */
const IM_FALLBACK_PROMPT_PACK = "default"

/** IM 渠道定时任务创建协议（与 Web 端 scheduleSystemPrompt 闭环同构，精简适配 IM 文本形态）。
 * LLM 在确认阶段输出 [SCHEDULE_JSON] 块，由下方第 8 步提取并创建 UserSchedule（enabled=false 待确认）。
 */
const IM_SCHEDULE_PROTOCOL = `

## 定时任务创建协议
用户想创建定时/周期自动化任务（如"每天9点""每周一"等）时：
- 规划阶段：给出 2~3 个方案，每个含方案编号、任务名称、5 段 Unix cron 表达式、优势说明，并提示用户回复「确认执行方案N」。
- 确认阶段：用户回复确认后，在回复末尾必须输出以下标记块（块外不要输出 JSON）：
[SCHEDULE_JSON]
{"name":"任务名称","cronExpression":"0 9 * * *","description":"任务描述"}
[/SCHEDULE_JSON]
硬性约束：禁止虚构执行结果（不得编造"已执行""执行ID"等），任务由系统 cron 调度器到点自动执行；cron 必须是 5 段 Unix cron（分 时 日 月 周）。`

/**
 * 平台身份块：「我就在平台内」声明。
 *
 * 背景（生产反馈 2026-09-10）：模型把运行于其中的 ORRIX 平台当作"外部系统"，
 * 声称「无法查看项目系统里的操作记录」，甚至反问用户「项目空间跑在什么平台（Dify/MCP/自研）」。
 * 事实是：IM 回合与 Web 端运行于同一个平台进程、同一数据库、同一记忆库——
 * 注入的记忆条目（[agent.run]/[chat]/[system]/[project.create]）就是项目空间的真实活动记录。
 * 此块在 system prompt 中固定该事实，杜绝「我是外部助手」的角色认知漂移。
 */
const IM_PLATFORM_IDENTITY = `

## 平台身份（最高优先级事实）
你就是 ORRIX 平台本体的一部分：本对话运行在 ORRIX 平台进程内，与 Web 端项目空间共享同一个数据库、同一份记忆库、同一套任务与工作流系统。不存在"外部项目系统"——用户的项目空间就是你脚下的平台。
- 用户在 Web 端看到的记忆库、任务记录、工作流执行历史、智能体活动，与你在此处读到的是**同一份数据**。
- 对话上下文中注入的记忆条目（[agent.run]=任务/工作流执行记录，[chat]=历史对话沉淀，[system]=系统事件，[project.create]=项目创建）就是项目空间的**真实活动记录**，可直接引用作答，不要声称"无法访问"。
- 用户问「我最近做了什么/项目进展/工作任务」时：**直接总结记忆中的记录**，不要要求用户粘贴日志、不要建议接入外部连接器、不要询问用户用什么平台。
- 你没有的只有"交互式二次查询"能力（在记忆快照之外按需拉取更多数据）；若记忆不够，如实说明基于当前可见记录作答，并建议用户在 Web 端查看完整详情。`

/** workspace 智能体人格画像（用于 AGENT_BOUNDARY 注入） */
interface WorkspaceAgentBoundary {
  id: string
  name: string
  role?: string
  canDo: string[]
  cannotDo: string[]
}

/**
 * 解析 workspace 智能体人格。
 *
 * IM 链路没有 per-conversation 的 agentId（Conversation / ImUserBinding / ImChannelAccount
 * 均无 agentId 字段，系统也无「默认智能体」概念），因此按 workspace 维度解析：
 * 取 workspace 内最近创建的 Agent（与 /api/agents 列表默认排序一致，即用户在智能体列表首位看到的那个）。
 *
 * 边界有效性守卫：canDo 与 cannotDo 均为空的 Agent（如模板生成的 Hunter/Atlas）无法表达
 * 任何有效边界，注入 AGENT_BOUNDARY 反而触发「超出 canDo 即拒绝」条款拒绝一切请求
 * （生产事故 2026-09-10：「查询最近工作」被无理由拒绝）。此时返回 undefined，
 * 退化为 ORRIX 平台人格（与 Web 端默认对话无 agentConfig 的行为对称）。
 * 失败不阻断：任何异常返回 undefined。
 */
async function resolveWorkspaceAgentBoundary(
  workspaceId: string
): Promise<WorkspaceAgentBoundary | undefined> {
  try {
    const agent = await prisma.agent.findFirst({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, role: true, canDo: true, cannotDo: true },
    })
    if (!agent) return undefined
    const canDo = parseJsonField<string[]>(agent.canDo, [])
    const cannotDo = parseJsonField<string[]>(agent.cannotDo, [])
    if (canDo.length === 0 && cannotDo.length === 0) {
      logger.info("[im/run-chat-turn] workspace 最新智能体无有效边界（canDo/cannotDo 均空），跳过 AGENT_BOUNDARY", {
        workspaceId,
        agentId: agent.id,
        agentName: agent.name,
      })
      return undefined
    }
    return {
      id: agent.id,
      name: agent.name,
      role: agent.role ?? undefined,
      canDo,
      cannotDo,
    }
  } catch (err) {
    logger.warn("[im/run-chat-turn] 解析 workspace 智能体失败（退化为通用人格）", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    return undefined
  }
}

/**
 * 构建 AGENT_BOUNDARY 注入块。
 * 模板与 Web 端 packages/agent-os chat-handler.ts 的 agentBoundaryContext 逐字一致，
 * 保证同一 workspace 下 IM 与 Web 端的人格表述完全相同。
 */
function buildAgentBoundaryBlock(agent?: WorkspaceAgentBoundary): string {
  if (!agent) return ""
  return (
    "\n\n【AGENT_BOUNDARY — 智能体身份与行为边界】\n" +
    `当前对话已绑定智能体: ${agent.name}(${agent.id})\n` +
    `角色定位: ${agent.role ?? "(未指定)"}\n` +
    `允许行为(canDo):\n- ${agent.canDo.join("\n- ")}\n` +
    `禁止行为(cannotDo,违反时必须拒绝并说明原因):\n- ${agent.cannotDo.join("\n- ")}\n` +
    `当用户请求超出 canDo 范围或命中 cannotDo 时,你必须明确拒绝并说明原因,不得绕过。\n` +
    "【AGENT_BOUNDARY 结束】"
  )
}

/**
 * 解析 workspace 已安装的行业提示词包 id。
 *
 * 「同一大脑」的关键一环：Web 端由 buildWorkspaceContext 依据 IndustryPackInstallation
 * 推导 ctx.industryId 后注入行业人格（ORRIX 身份即位于 foreign-trade/prompts/hermes.md）。
 * IM 链路原先硬编码 "default" —— 而 industry-packs/default 并不存在，导致飞书 system
 * prompt 头部恒为空、无 ORRIX 身份，表现为"独立人格的通用 AI"。
 * 此处改为与 Web 端同源：取该 workspace 最近安装的行业包。
 * 无安装记录或查询失败时回退 IM_FALLBACK_PROMPT_PACK，保持既有行为（不阻断回合）。
 */
async function resolveWorkspaceIndustryPackId(workspaceId: string): Promise<string> {
  try {
    const installed = await prisma.industryPackInstallation.findFirst({
      where: { workspaceId, status: "installed" },
      orderBy: { installedAt: "desc" },
      select: { packId: true },
    })
    return installed?.packId ?? IM_FALLBACK_PROMPT_PACK
  } catch (err) {
    logger.warn("[im/run-chat-turn] 解析 workspace 行业包失败（回退默认包）", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    return IM_FALLBACK_PROMPT_PACK
  }
}

/** IM 对话回合业务错误（消息文案可直接透出给 IM 用户） */
export class ChatTurnError extends Error {}

export interface RunChatTurnInput {
  conversationId: string
  workspaceId: string
  userId: string
  text: string
  traceId?: string | null
}

export interface RunChatTurnResult {
  reply: string
  userMessageId: string
  assistantMessageId: string
  provider: string
  model: string
  /** 本回合从回复中提取并创建的定时任务（enabled=false 待用户在 Web 端确认启用） */
  createdSchedule?: {
    id: string
    name: string
    cronExpression: string
  }
}

/**
 * 执行一个 IM 对话回合：user 消息落库 → 加载会话历史 → Agent 生成回复 → 回复落库。
 *
 * 状态责任：user 消息先于 LLM 调用落库（LLM 失败时用户消息不丢，重试回合可直接续上下文）。
 * LLM 调用失败 / 空回复抛错，由调用方决定队列状态与用户提示。
 */
export async function runChatTurn(
  input: RunChatTurnInput
): Promise<RunChatTurnResult> {
  // 1. 会话归属校验（workspace + user 双重隔离，与 messages API 同构）
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: input.conversationId,
      workspaceId: input.workspaceId,
      userId: input.userId,
    },
    select: { id: true },
  })
  if (!conversation) {
    throw new ChatTurnError("对话不存在或无权访问")
  }

  // 2. user 消息落库（先于 LLM 调用，失败重试不丢消息）
  const userMessageId = randomUUID()
  await auditedWrite(
    {
      actor: `im:${input.userId}`,
      action: "im.chat.user_message",
      targetType: "conversation",
      targetId: input.conversationId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "user",
      workspaceId: input.workspaceId,
      detail: `IM 渠道消息写入对话 ${input.conversationId}`,
    },
    async () => {
      await prisma.conversationMessage.create({
        data: {
          id: userMessageId,
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          role: "user",
          content: input.text,
          traceId: input.traceId ?? null,
        },
      })
      await prisma.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      })
    }
  )

  // 3. 加载最近历史（刚落库的 user 消息天然在末尾，作为本轮 user 输入）
  const history = await prisma.conversationMessage.findMany({
    where: { conversationId: input.conversationId, role: { in: ["user", "assistant"] } },
    orderBy: { createdAt: "desc" },
    take: IM_HISTORY_LIMIT,
  })
  const messages: StreamMessage[] = history
    .reverse()
    .map((m) => ({ role: m.role, content: m.content }))

  // 4. 系统提示词组装（行业包 + 治理条款 + 人格边界 + 记忆上下文 + 定时任务创建协议；
  //    getGovernanceClause 返回值自带 \n\n 前缀）
  //
  //    记忆检索：与 Web 端同源同池（workspace 级 Memory 表，全 workspace 成员共享）。
  //    入口经 assertContextInjectionAllowed 熔断器门控，Fail-Closed：熔断器 tripped 时
  //    retrieveMemoryContext 返回空块，不向 prompt 注入任何长期记忆（符合 P0 安全边界）。
  //    includeRecent：关键词命中之外，按时间倒序补最近 N 条记忆——用户仅发「继续」等
  //    泛化语时也能看见最近沉淀，解决「看不见最近记录」。
  let memoryContextBlock = ""
  try {
    const memResult = await retrieveMemoryContext({
      workspaceId: input.workspaceId,
      userMessage: input.text,
      taskId: input.conversationId,
      includeRecent: true,
    })
    // P0 §6 Fail-Closed：记忆块命中 RESTRICTED 值模式（密钥/凭据/系统配置）时，
    // 拒绝注入（回退到"零记忆上下文"），绝不把受限内容送入 LLM。
    if (memResult.memoryContextBlock) {
      const restrictedHits = scanRestrictedValues(memResult.memoryContextBlock)
      if (restrictedHits.length > 0) {
        logger.warn("[im/run-chat-turn] 记忆块命中 RESTRICTED 值模式，已拒绝注入（Fail Closed）", {
          conversationId: input.conversationId,
          workspaceId: input.workspaceId,
          hitCount: restrictedHits.length,
        })
      } else {
        memoryContextBlock = memResult.memoryContextBlock
      }
    }
  } catch (err) {
    logger.warn("[im/run-chat-turn] retrieveMemoryContext 失败（不阻断回合）", {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  //    人格统一：注入与 Web 端逐字一致的 AGENT_BOUNDARY，使飞书与网页呈现同一智能体人格。
  const agentBoundary = buildAgentBoundaryBlock(
    await resolveWorkspaceAgentBoundary(input.workspaceId)
  )

  const governance = await getGovernanceClause()
  //    行业人格：按 workspace 已装行业包解析（与 Web 端 buildWorkspaceContext 同源），
  //    使飞书获得与网页一致的 ORRIX 行业身份，而非通用 AI 人格。
  const industryPackId = await resolveWorkspaceIndustryPackId(input.workspaceId)
  const industryPrompt = loadIndustryPrompt(industryPackId, IM_PROMPT_KEY) ?? ""
  const system = `${industryPrompt}${governance}${agentBoundary}${memoryContextBlock}${IM_PLATFORM_IDENTITY}${IM_SCHEDULE_PROTOCOL}`

  // 5. 模型路由（与 Web 端 chat 同策略）
  const routing = await selectModel({
    taskType: "chat",
    riskLevel: "low",
    estimatedTokens: Math.ceil((input.text.length + system.length) / 2) + 256,
    workspaceId: input.workspaceId,
  })

  // 6. Agent 流式调用：累积非推理 delta 为完整回复；用量经 AsyncLocalStorage 归属 workspace/user
  let reply = ""
  try {
    await withLlmUsageContext(
      {
        workspaceId: input.workspaceId,
        userId: input.userId,
        product: "Chat",
        sourceLabel: "IM 对话",
      },
      () =>
        openChatStream(
          {
            provider: routing.provider,
            model: routing.model,
            system,
            messages,
            maxTokens: IM_MAX_TOKENS,
          },
          (delta, isReasoning) => {
            if (!isReasoning) reply += delta
          }
        )
    )
  } catch (err) {
    logger.error("[im/run-chat-turn] Agent 流式调用失败", {
      conversationId: input.conversationId,
      provider: routing.provider,
      model: routing.model,
      error: err instanceof Error ? err.message : String(err),
      traceId: input.traceId ?? null,
    })
    throw err
  }

  const trimmedReply = reply.trim()
  if (!trimmedReply) {
    throw new ChatTurnError("Agent 未返回回复内容")
  }

  // 7. assistant 回复落库
  const assistantMessageId = randomUUID()
  await auditedWrite(
    {
      actor: `im:${input.userId}`,
      action: "im.chat.assistant_message",
      targetType: "conversation",
      targetId: input.conversationId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "system",
      workspaceId: input.workspaceId,
      detail: `Agent 回复写入对话 ${input.conversationId}`,
    },
    async () => {
      await prisma.conversationMessage.create({
        data: {
          id: assistantMessageId,
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          role: "assistant",
          content: trimmedReply,
          traceId: input.traceId ?? null,
        },
      })
      await prisma.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      })
    }
  )

  // 7.5 记忆沉淀（「同一大脑」统一）：本回合 user + assistant 写入 workspace 级 Memory 表，
  //     与 Web 端 chat-route-service 同源同池（全 workspace 成员共享），使飞书对话可被
  //     Web/其它渠道检索到，反之亦然。
  //     机密守卫：与 Web 端一致——回复命中机密检查时跳过写入，泄露内容不入记忆库。
  //     失败不阻断回合：记忆写入异常仅记日志。
  try {
    if (checkConfidentialLeak(trimmedReply).blocked) {
      logger.warn("[im/run-chat-turn] 机密检查命中，跳过 writeChatMemory（泄露内容不入记忆库）", {
        conversationId: input.conversationId,
        workspaceId: input.workspaceId,
      })
    } else {
      await writeChatMemory({
        workspaceId: input.workspaceId,
        userMessage: input.text,
        assistantResponse: trimmedReply,
        taskId: input.conversationId,
        actor: `im:${input.userId}`,
      })
    }
  } catch (memErr) {
    logger.warn("[im/run-chat-turn] writeChatMemory 失败（不阻断回合）", {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      error: memErr instanceof Error ? memErr.message : String(memErr),
    })
  }

  // 8. 对话内创建定时任务（与 Web 端 chat-route-service onComplete 同构闭环）：
  //    提取基于完整原始回复（含 [SCHEDULE_JSON] 块），先于出站截断；失败不阻断回合
  const SCHEDULE_BLOCK_RE = /\[SCHEDULE_JSON\][\s\S]*?\[\/SCHEDULE_JSON\]/
  const hadScheduleBlock = SCHEDULE_BLOCK_RE.test(trimmedReply)
  let createdSchedule: RunChatTurnResult["createdSchedule"]
  try {
    let schedulePayload = extractAutomationJson(trimmedReply)
    if (!schedulePayload && isScheduleConfirmation(input.text)) {
      // 确认类回复（如"确认执行方案1"）不含 cron，由 LLM 从对话历史提取用户选定方案
      schedulePayload = await extractAutomationViaLLM(
        input.text,
        messages as Array<{ role: string; content: string }>
      )
    }
    if (schedulePayload) {
      let cronExpression = schedulePayload.cronExpression.trim()
      const parts = cronExpression.split(/\s+/)
      if (parts.length === 4) cronExpression = `${cronExpression} *`
      const { AUTOMATION_TEMPLATES } = await import("@/lib/server/scheduler/automation-templates")
      const nameLower = schedulePayload.name.toLowerCase()
      const descLower = (schedulePayload.description ?? "").toLowerCase()
      const matchedTemplate = AUTOMATION_TEMPLATES.find((t) => {
        const titleLower = t.title.toLowerCase()
        const topic = (t.inputTemplate as { topic?: string } | undefined)?.topic
          ?.toLowerCase()
          .split(" ")[0]
        return (
          nameLower.includes(titleLower) ||
          titleLower.includes(nameLower) ||
          (topic ? descLower.includes(topic) : false)
        )
      })
      const { createScheduleViaOpenClaw } = await import(
        "@/lib/server/adapters/openclaw/cron-adapter"
      )
      const created = await createScheduleViaOpenClaw({
        name: schedulePayload.name,
        cronExpression,
        description: schedulePayload.description,
        workspaceId: input.workspaceId,
        enabled: false,
      })
      if (matchedTemplate) {
        await prisma.userSchedule
          .update({
            where: { id: created.id },
            data: {
              templateId: matchedTemplate.id,
              targetWorkflowTemplateId: matchedTemplate.targetWorkflowTemplateId,
            },
          })
          .catch(() => undefined)
      }
      await writeAuditLog({
        actor: `im:${input.userId}`,
        action: AuditAction.SCHEDULE_CREATED,
        targetType: "userSchedule",
        targetId: created.id,
        detail: `[IM 对话创建] 定时任务 "${created.name}"，cron: ${created.cronExpression}，待用户确认启用${
          matchedTemplate ? `（已匹配模板: ${matchedTemplate.title}）` : ""
        }`,
        riskLevel: "low",
        workspaceId: input.workspaceId,
        traceId: input.traceId ?? undefined,
        contextSnapshot: {
          name: created.name,
          cronExpression: created.cronExpression,
          source: "im-chat-ai-generated",
          matchedTemplateId: matchedTemplate?.id ?? "__ai_generated__",
        },
      })
      createdSchedule = {
        id: created.id,
        name: created.name,
        cronExpression: created.cronExpression,
      }
    }
  } catch (autoErr) {
    logger.error("[im/run-chat-turn] IM 对话创建定时任务失败（不阻断回合）", {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      error: autoErr instanceof Error ? autoErr.message : String(autoErr),
      traceId: input.traceId ?? null,
    })
  }

  // 9. 出站显示版：剥离 [SCHEDULE_JSON] 标记块（信息已提取落库），附加创建结果提示；
  //    落库保留原始回复（与 Web 端一致），保证后续回合 LLM 可从历史提取方案
  let displayReply = trimmedReply
  if (hadScheduleBlock) {
    displayReply = trimmedReply.replace(SCHEDULE_BLOCK_RE, "").trim()
    if (!displayReply) {
      displayReply = createdSchedule
        ? `✅ 定时任务「${createdSchedule.name}」已创建。`
        : "已处理你的定时任务请求，详情请到 Web 端「自动化」面板查看。"
    }
  }
  if (createdSchedule) {
    displayReply += `\n\n✅ 定时任务「${createdSchedule.name}」已创建（cron: ${createdSchedule.cronExpression}）。当前为待确认状态，请到 Web 端「自动化」面板启用后生效。`
  }

  logger.info("[im/run-chat-turn] 对话回合完成", {
    conversationId: input.conversationId,
    userMessageId,
    assistantMessageId,
    provider: routing.provider,
    model: routing.model,
    replyLength: displayReply.length,
    createdScheduleId: createdSchedule?.id ?? null,
    traceId: input.traceId ?? null,
  })

  return {
    reply: displayReply,
    userMessageId,
    assistantMessageId,
    provider: routing.provider,
    model: routing.model,
    createdSchedule,
  }
}
