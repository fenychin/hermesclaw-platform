import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { TaskEnvelopeSchema, type TaskEnvelope } from "@hermesclaw/event-contracts"
import type { AutomationLevel, RiskLevel } from "@hermesclaw/event-contracts"
import type {
  HarnessBundle,
  WorkflowTemplate,
  AgentPolicy,
  SkillBinding,
  ContextPolicy,
  MemoryPolicy,
  ConnectorPolicy,
  EvalRuleSet,
} from "@hermesclaw/event-contracts"
import { selectModel, type RouteRiskLevel } from "@/lib/server/model-router"
import { callAnthropicStructured, callDeepSeekJson, callLlmText, resolveLlmProvider, isProviderAvailable } from "@/lib/server/llm-provider"
import { isTavilyAvailable } from "@hermesclaw/openclaw-adapter"
import { writeAuditLog } from "@/lib/server/audit"
import type { AuditRiskLevel } from "@/types"
import { actorFromSession } from "@/lib/server/audit"
import { GuardrailError } from "@/lib/server/exceptions"
import { withTraceStep } from "./reasoning-trace"
import type { ReasoningTrace } from "@hermesclaw/event-contracts"
import { loadManifest } from "@/lib/server/industry-pack-loader"
import type { IndustryPackManifest, PackCapabilityEntry } from "@hermesclaw/event-contracts"

// ============================================================
// 聊天意图分流（Phase 1）— Industry Pack 层
// 纯规则分类器：快速、可审计、无 LLM 延迟。
// 决策结果 IntentDecision 由 Hermes 控制面消费，决定是否创建任务。
// ============================================================

/** 意图决策结果：answer=纯问答（不建任务）；deliverable=交付型请求（经 Hermes 建任务） */
export interface IntentDecision {
  decision: "answer" | "deliverable"
  /** answer → "chat.answer"；deliverable → 推导的动作类型（如 email.send / code.modify / deploy） */
  actionType: string
  automationLevel: AutomationLevel
  riskLevel: RiskLevel
  /** 是否需要审批（riskLevel∈{high,critical} 或 automationLevel∈{L3,L4}） */
  requiresApproval: boolean
  /** 分类理由（审计可追溯） */
  rationale: string
}

/**
 * LLM 驱动的技能工作流前缀（前端 /workspace/chat 四个快捷卡片）。
 *
 * 历史问题 v3.44.x-dev：四个快捷工作流（分析询盘 / 生成开发信 / 创建报价单 / 客户画像）
 *   的 prompt 模板以 `[触发工作流: ...]` 开头，被下方通配 `触发(工作流|任务)` 吞噬，
 *   误判为 `connector.call` deliverable 派发 → /api/chat 返回 JSON 而不调 LLM → 用户
 *   看到 "已派发交付任务（connector.call）（状态：running）" 短文本，看不到 LLM 实际
 *   生成的询盘分析 / 开发信 / 报价表 / 客户画像内容，"OPENCLAW 执行证据" 区始终为空。
 *
 * 修复：在通配 deliverable 匹配前先检查这 4 个 LLM 驱动的技能工作流前缀，命中则直接
 *   判定为 answer（走 LLM 流，把工作流的实际生成内容通过 SSE 推到前端，由
 *   Streamdown 渲染为 Markdown）。Skill/Agent 上下文由调用方在 systemPrompt 透传。
 *
 * 严禁放在 DELIVERABLE_PATTERNS 之后：DELIVERABLE_PATTERNS.find() 会优先命中
 *   "触发(工作流|任务)" 通配，把 4 个工作流错分为 connector.call。
 */
const LLM_DRIVEN_SKILL_WORKFLOWS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /\[触发工作流:\s*分析询盘/i, label: "分析询盘" },
  { pattern: /\[触发工作流:\s*生成开发信/i, label: "生成开发信" },
  { pattern: /\[触发工作流:\s*创建报价单/i, label: "创建报价单" },
  { pattern: /\[触发工作流:\s*客户画像/i, label: "客户画像" },
]

/**
 * 交付型意图关键词集合（Industry Pack 语义层）。
 * 命中任一即判为 deliverable；未命中则 answer。
 * 覆盖：代码修改 / 文件生成 / 研究 / 外部动作 / 数据写入 / 部署。
 */
const DELIVERABLE_PATTERNS: Array<{ pattern: RegExp; actionType: string; label: string }> = [
  // ─── 代码 / 文件生成 ───
  { pattern: /(写|生成|修改|重构|创建|实现|开发)(代码|脚本|函数|组件|页面|文件|接口|API)/i, actionType: "code.modify", label: "代码/文件生成" },
  { pattern: /(edit|write|create|refactor|implement|generate)\s+(code|file|script|function|component|page|api)/i, actionType: "code.modify", label: "代码/文件生成" },
  // ─── 部署 / 发布 ───
  { pattern: /部署|发布上线|上线|publish|deploy|rollout/i, actionType: "deploy", label: "部署/发布" },
  // ─── 外部动作（邮件/消息/通知） ───
  { pattern: /发送(邮件|消息|通知|信)|发信|发邮件|send\s+(email|message|notification)/i, actionType: "email.send", label: "外部动作" },
  // ─── 数据写入 / 删除 ───
  { pattern: /(写入|更新|删除|插入|修改|清空)(数据库|数据|记录|订单|客户|报价)/i, actionType: "data.write", label: "数据写入" },
  { pattern: /(write|update|delete|insert|modify|clear)\s+(database|data|record|order|customer|quotation)/i, actionType: "data.write", label: "数据写入" },
  // ─── 研究型交付（深度研究/调研/竞品分析 → 需产出交付物） ───
  { pattern: /(深度研究|deep\s*research|帮我研究|调研一下|竞品分析|市场分析|市场调研)/i, actionType: "research.deliverable", label: "研究型交付" },
  // ─── 连接器 / API 调用 ───
  { pattern: /调用(连接器|API|接口)|connector\s+call|call\s+api|触发(工作流|任务)/i, actionType: "connector.call", label: "连接器调用" },
  // ─── 安排 / 预定（自动化任务） ───
  { pattern: /(安排|预定|设置|创建)(定时|周期|自动化|cron|任务|提醒)/i, actionType: "schedule.create", label: "自动化安排" },
]

/** 高风险动作关键词（用于 deliverable 路径的风险等级派生） */
const HIGH_RISK_DELIVERABLE_PATTERN = /发送|发信|邮件|email|删除|delete|付款|支付|转账|取消订单|退款|pay|transfer|cancel\s+order|refund|部署|deploy/i

/**
 * 聊天意图分类器（规则型，Industry Pack 层）。
 *
 * - 命中 DELIVERABLE_PATTERNS → deliverable，并派生 actionType/riskLevel
 * - 未命中 → answer（纯问答，不创建任务）
 *
 * 不调用 LLM，零额外延迟；分类理由写入 rationale 供审计追溯。
 */
export function classifyChatIntent(
  inputText: string,
  opts: { automationLevel?: AutomationLevel; workspaceAutomationLevel?: AutomationLevel } = {},
): IntentDecision {
  const automationLevel: AutomationLevel = opts.automationLevel || opts.workspaceAutomationLevel || "L2"

  // v3.44.x-dev 修复：先检查 LLM 驱动的 4 个快捷技能工作流前缀。
  // 必须先于下方通配 deliverable 匹配，否则会被 `触发(工作流|任务)` 误判为 connector.call。
  const llmDrivenWorkflow = LLM_DRIVEN_SKILL_WORKFLOWS.find((w) => w.pattern.test(inputText))
  if (llmDrivenWorkflow) {
    return {
      decision: "answer",
      actionType: "skill.compose",
      automationLevel,
      riskLevel: "low",
      requiresApproval: false,
      rationale: `命中 LLM 驱动的技能工作流（${llmDrivenWorkflow.label}），走 LLM 流生成内容`,
    }
  }

  const matched = DELIVERABLE_PATTERNS.find((p) => p.pattern.test(inputText))

  if (!matched) {
    return {
      decision: "answer",
      actionType: "chat.answer",
      automationLevel,
      riskLevel: "low",
      requiresApproval: false,
      rationale: "未命中交付型意图关键词，判定为纯问答",
    }
  }

  const isHighRisk = HIGH_RISK_DELIVERABLE_PATTERN.test(inputText)
  let riskLevel: RiskLevel
  if (automationLevel === "L4") riskLevel = "critical"
  else if (automationLevel === "L3") riskLevel = isHighRisk ? "high" : "medium"
  else if (automationLevel === "L2") riskLevel = isHighRisk ? "medium" : "low"
  else riskLevel = "low"

  const requiresApproval = riskLevel === "high" || riskLevel === "critical" || automationLevel === "L3" || automationLevel === "L4"

  return {
    decision: "deliverable",
    actionType: matched.actionType,
    automationLevel,
    riskLevel,
    requiresApproval,
    rationale: `命中交付型意图: ${matched.label} (actionType=${matched.actionType})`,
  }
}

/** 意图提取 JSON Schema（供 task-dispatch-service 等模块复用） */
export const INTENT_EXTRACT_SCHEMA = {
  type: "object",
  properties: {
    actionType: {
      type: "string",
      description: "提取的动作类型，必须是非空字符串，表示该任务要执行的动作，例如 email.send, database.query, wechat.send"
    },
    input: {
      type: "object",
      description: "执行该动作所需的参数键值对，包含任务所需的具体参数"
    },
    callbackTarget: {
      type: "string",
      description: "回调的目标标识，如果用户未指定，默认输出 workflow-callback"
    }
  },
  required: ["actionType", "input"],
  additionalProperties: false
} as const;

/** 意图解析系统提示词（供 task-dispatch-service 等模块复用） */
export const INTENT_SYSTEM_PROMPT = `你是一个意图解析器，负责将用户的自然语言意图解析为结构化的任务参数。
你需要提取以下字段：
1. actionType: 任务要执行的具体动作，必须是一个简短明确的标识符，如 email.send, inquiry.analyze。
2. input: 动作所需的详细参数键值对，需根据用户输入的自然语言提取。例如，如果是发送邮件，需包含 to, subject, content 等字段。
3. callbackTarget: 回调的目标。如果未指明，请默认使用 "workflow-callback"。`;

/**
 * 将用户自然语言意图解析为 TaskEnvelope
 * 
 * 遵守 AGENTS.md §2.1、§3.1 和 CLAUDE.md §4.1。
 */
export async function parseIntentToTaskEnvelope(
  input: string,
  context: {
    workspaceId: string;
    agentId: string;
    industryId: string;
    automationLevel: AutomationLevel;
    riskLevel: RiskLevel;
    taskId?: string;
    workflowRunId?: string;
  },
  trace?: ReasoningTrace
): Promise<TaskEnvelope> {
  return withTraceStep(
    trace,
    {
      type: 'intent.parse',
      label: '理解您的指令',
      inputs: { userInput: input, agentId: context.agentId },
    },
    async (step) => {
      // 1. 安全护栏：L4 自动化等级绝对禁止自动执行，审批通道亦不得放行
      if (context.automationLevel === "L4") {
        throw new GuardrailError("L4 动作绝对禁止系统自动审批与执行");
      }

      // 2. 模型路由决策
      // 将 RiskLevel ("low" | "medium" | "high" | "critical") 转换为 RouteRiskLevel ("low" | "medium" | "high")
      const routeRiskLevel: RouteRiskLevel =
        context.riskLevel === "critical" ? "high" : (context.riskLevel as RouteRiskLevel);

      const decision = await selectModel({
        taskType: "workflow",
        riskLevel: routeRiskLevel,
        estimatedTokens: 1000,
        workspaceId: context.workspaceId,
      });

      // 3. 调用 LLM 获取结构化输出
      let parsedResult: { actionType: string; input: Record<string, unknown>; callbackTarget?: string };

      if (decision.provider === "anthropic") {
        const raw = await callAnthropicStructured({
          systemPrompt: INTENT_SYSTEM_PROMPT,
          userPrompt: input,
          schema: INTENT_EXTRACT_SCHEMA as Record<string, unknown>,
          model: decision.model,
          thinking: false,
        });
        parsedResult = raw as typeof parsedResult;
      } else {
        const raw = await callDeepSeekJson({
          systemPrompt: `${INTENT_SYSTEM_PROMPT}
只输出一个符合以下 JSON 结构的 JSON 对象，不要包含任何额外文字或 Markdown 标记包裹：
{
  "actionType": "动作类型",
  "input": {},
  "callbackTarget": "回调目标"
}`,
          userPrompt: input,
          model: decision.model,
        });
        parsedResult = raw as typeof parsedResult;
      }

      // 校验模型解析结果的基本完整性
      if (!parsedResult || !parsedResult.actionType || !parsedResult.input) {
        throw new Error("模型意图解析失败，无法解析出 actionType 或 input。");
      }

      // 4. 组装并生成唯一 Key
      const taskId = context.taskId || crypto.randomUUID();
      const workflowRunId = context.workflowRunId || crypto.randomUUID();
      const idempotencyKey = crypto.randomUUID();

      const taskEnvelopeData = {
        taskId,
        workflowRunId,
        workspaceId: context.workspaceId,
        industryId: context.industryId,
        agentId: context.agentId,
        actionType: parsedResult.actionType,
        input: parsedResult.input,
        automationLevel: context.automationLevel,
        riskLevel: context.riskLevel,
        idempotencyKey,
        callbackTarget: parsedResult.callbackTarget || "workflow-callback",
        policySnapshotVersion: "1.0.0",
        version: "1.0.0",
      };

      // 5. 写入 AuditLog
      const actor = await actorFromSession();
      const auditRiskLevel: AuditRiskLevel =
        context.riskLevel === "critical" ? "high" : (context.riskLevel as AuditRiskLevel);

      await writeAuditLog({
        actor,
        action: "workflow.generate",
        targetType: "task",
        targetId: taskId,
        detail: `用户意图解析成功: "${input}" -> 动作: "${taskEnvelopeData.actionType}"`,
        riskLevel: auditRiskLevel,
        workspaceId: context.workspaceId,
        workflowRunId,
      });

      step._pendingUpdate = {
        outputs: {
          actionType: parsedResult.actionType,
          input: parsedResult.input,
        },
        reasoning: `使用 ${decision.model}（${decision.provider}）将用户指令解析为动作「${parsedResult.actionType}」`,
        modelUsed: decision.model,
      }

      // 6. Zod 强校验确保绝对合规，校验失败将抛出 ZodError，杜绝绕过
      return TaskEnvelopeSchema.parse(taskEnvelopeData);
    }
  );
}

/**
 * Wizard 三步引导输入。
 *
 * 由 AgentCreationWizard 前端收集后，交给 parseWizardIntent 解析为 ParsedIntent。
 */
export interface WizardInput {
  goal: string
  selectedSkillIds: string[]
  humanGates: string[]
  workspaceId: string
  industryId: string
  agentId?: string
  taskId?: string
  workflowRunId?: string
}

/** Wizard 意图解析结果。 */
export interface ParsedIntent {
  /** 分类后的动作类型（来自 Industry Pack skill id）。 */
  actionType: string
  /** 规则约束后的风险等级。 */
  riskLevel: RiskLevel
  /** 与 manifest 匹配成功的技能列表。 */
  matchedSkills: Array<{
    skillId: string
    displayName: string
    version: string
  }>
  /** 置信度：LLM 分类为 0.9，Fallback Rule Engine 为 0.5。 */
  confidence: number
}

/** human-in-loop 工作流节点定义。 */
export interface HumanInLoopNodeDef {
  id: string
  kind: "human-approval"
  config: {
    label: string
    description: string
  }
}

/** skillBinding 草稿（供 generateHarnessBundle 消费）。 */
export interface WizardSkillBindingDraft {
  skillId: string
  displayName: string
  version: string
}

/**
 * 加载 Industry Pack manifest，并提取技能列表。
 *
 * 是 loadManifest 的 Wizard 场景包装，统一封装 workspaceId 注入与 skill 过滤。
 */
async function loadIndustryManifest(
  industryId: string,
  workspaceId: string
): Promise<{ skills: PackCapabilityEntry[] } | null> {
  const manifest = await loadManifest(industryId, workspaceId)
  if (!manifest) return null
  const skills = manifest.capabilities.filter((cap) => cap.type === "skill")
  return { skills }
}

/**
 * 解析 Wizard 三步引导输入为 ParsedIntent。
 *
 * 流程：
 * 1. 通过 industryId 加载 Industry Pack manifest；
 * 2. 调用 LLM 前检查 Tavily / LLM Key 可用性，任一不可用则降级至 Fallback Rule Engine；
 * 3. LLM 将 goal 分类为 manifest 中 skill 预设 actionType（Fallback 时用规则关键词匹配）；
 * 4. 将 selectedSkillIds 与 manifest 中的 skill 做 fuzzy match，不存在时直接报错；
 * 5. 按规则约束推导 riskLevel（high / medium），不允许 LLM 自由输出；
 * 6. 返回 ParsedIntent。
 *
 * 注意：本函数不创建 ReasoningTrace，trace 包裹由调用方（wizard-create 路由）负责。
 */
export async function parseWizardIntent(input: WizardInput): Promise<ParsedIntent> {
  const { goal, selectedSkillIds, humanGates, workspaceId, industryId, taskId } = input

  // 1. 加载 Industry Pack manifest（行业差异唯一来源）
  const manifest = await loadIndustryManifest(industryId, workspaceId)
  const skillCapabilities = manifest?.skills || []

  // 2. 检查 Tavily / LLM Key 可用性
  const tavilyAvailable = isTavilyAvailable()
  const llmAvailable = isProviderAvailable("anthropic") || isProviderAvailable("deepseek")

  let actionType: string
  let confidence: number

  if (!tavilyAvailable || !llmAvailable) {
    // Fallback Rule Engine（参照 proposal-engine Fallback 机制）
    actionType = fallbackClassifyActionType(goal, skillCapabilities)
    confidence = 0.5

    await writeAuditLog({
      actor: await actorFromSession().catch(() => "system"),
      action: "proposal.generation.fallback",
      targetType: "task",
      targetId: taskId || crypto.randomUUID(),
      detail: `Wizard 意图解析降级至 Fallback Rule Engine：Tavily=${tavilyAvailable}, LLM=${llmAvailable}`,
      riskLevel: "medium",
      workspaceId,
    })
  } else {
    // 3. 调用 LLM 将 goal 分类为 actionType
    actionType = await classifyGoalWithLlm(goal, skillCapabilities, industryId)
    confidence = 0.9
  }

  // 4. selectedSkillIds fuzzy match：不存在的 skillId 直接报错
  const matchedSkills = matchSelectedSkills(selectedSkillIds, skillCapabilities)

  // 5. 规则约束 riskLevel，不允许 LLM 自由输出
  const riskLevel = deriveWizardRiskLevel(goal)

  return {
    actionType,
    riskLevel,
    matchedSkills,
    confidence,
  }
}

/**
 * Fallback Rule Engine：当 Tavily / LLM 不可用时，基于关键词规则匹配 actionType。
 */
function fallbackClassifyActionType(
  goal: string,
  skills: PackCapabilityEntry[]
): string {
  const defaultActionType = skills[0]?.id || "general.task"
  if (skills.length === 0) {
    return defaultActionType
  }

  const normalizedGoal = goal.toLowerCase()
  let bestMatch: PackCapabilityEntry | undefined
  let bestScore = 0

  for (const skill of skills) {
    const haystacks = [
      skill.id.toLowerCase(),
      skill.displayName.toLowerCase(),
      skill.description.toLowerCase(),
      ...skill.tags.map((t) => t.toLowerCase()),
    ]
    let score = 0
    for (const hay of haystacks) {
      if (normalizedGoal.includes(hay)) {
        score += hay.length
      }
    }
    if (score > bestScore) {
      bestScore = score
      bestMatch = skill
    }
  }

  return bestMatch?.id || defaultActionType
}

/**
 * 调用 LLM 将用户目标分类为 manifest 中的 actionType。
 *
 * 如果 manifest 未安装或 LLM 不可用，回退到默认 actionType。
 */
async function classifyGoalWithLlm(
  goal: string,
  skills: PackCapabilityEntry[],
  industryId: string
): Promise<string> {
  const candidateTypes = skills.map((s) => s.id)
  const defaultActionType = candidateTypes[0] || "general.task"

  if (candidateTypes.length === 0) {
    return defaultActionType
  }

  const systemPrompt = `你是 HermesClaw 的行业意图分类器。请根据用户目标，从以下候选动作类型中选出最匹配的一个。
候选动作类型（来自 ${industryId} Industry Pack）：
${candidateTypes.map((t) => `- ${t}`).join("\n")}

要求：
1. 只输出一个动作类型字符串，不要任何解释、标点或 Markdown；
2. 如果都不匹配，输出 "general.task"。`

  const { provider, model } = resolveLlmProvider()
  const raw = await callLlmText({
    provider,
    model,
    systemPrompt,
    userPrompt: goal,
    maxTokens: 64,
  })
  const normalized = raw.trim().toLowerCase().replace(/["'`]/g, "")

  if (candidateTypes.includes(normalized)) {
    return normalized
  }
  // 允许部分匹配（如标签/显示名回退）
  const partial = skills.find(
    (s) =>
      s.id.toLowerCase().includes(normalized) ||
      normalized.includes(s.id.toLowerCase()) ||
      s.displayName.toLowerCase().includes(normalized) ||
      s.tags.some((t) => t.toLowerCase() === normalized)
  )
  return partial?.id || defaultActionType
}

/**
 * 将用户选择的 selectedSkillIds 与 manifest 中的 skill 做 fuzzy match。
 *
 * 任一 selectedSkillId 无法匹配到 skill 时直接抛出错误，禁止静默忽略。
 */
function matchSelectedSkills(
  selectedSkillIds: string[],
  skills: PackCapabilityEntry[]
): ParsedIntent["matchedSkills"] {
  const matched: ParsedIntent["matchedSkills"] = []
  const seen = new Set<string>()

  for (const selected of selectedSkillIds) {
    const normalizedSelected = selected.toLowerCase().trim()
    if (!normalizedSelected) continue

    const best = skills.find((skill) => {
      const haystacks = [
        skill.id.toLowerCase(),
        skill.displayName.toLowerCase(),
        ...skill.tags.map((t) => t.toLowerCase()),
      ]
      return haystacks.some(
        (h) =>
          h === normalizedSelected ||
          h.includes(normalizedSelected) ||
          normalizedSelected.includes(h)
      )
    })

    if (!best) {
      throw new Error(`selectedSkillId "${selected}" 在 Industry Pack ${skills.map((s) => s.id).join(", ")} 中未找到匹配 skill`)
    }

    if (!seen.has(best.id)) {
      seen.add(best.id)
      matched.push({
        skillId: best.id,
        displayName: best.displayName,
        version: best.version,
      })
    }
  }

  return matched
}

/**
 * 推导 Wizard 风险等级。
 *
 * 不允许 LLM 自由输出，必须按规则约束：
 * - goal 含"发送/删除/支付/修改订单"等高风险动词 → high
 * - 否则 → medium
 */
function deriveWizardRiskLevel(goal: string): RiskLevel {
  const highRiskVerbs = [
    "发送",
    "删除",
    "支付",
    "修改订单",
    "send",
    "delete",
    "remove",
    "pay",
    "payment",
    "transfer",
    "modify order",
    "change order",
  ]
  const normalizedGoal = goal.toLowerCase()
  const hasHighRisk = highRiskVerbs.some((verb) => normalizedGoal.includes(verb.toLowerCase()))
  return hasHighRisk ? "high" : "medium"
}

/**
 * 生成 HarnessBundle 所需的数据库绑定产物。
 *
 * 供 wizard-create 路由在持久化 Agent / Workflow / SkillBinding / Connector 后
 * 调用 captureSnapshot 生成 HarnessSnapshot。
 */
export interface HarnessBundlePackage {
  bundle: HarnessBundle
  dbBindings: {
    skillIds: string[]
    connectorIds: string[]
    workflowData: {
      name: string
      description: string
      nodes: unknown[]
      edges: unknown[]
    }
  }
}

/**
 * 根据 TaskEnvelope 生成 HarnessBundle。
 *
 * 从 taskEnvelope.input 中读取 wizard 上下文：
 * - actions: 用户选择的动作列表，映射为 SkillBinding
 * - humanGates: 需要人工审批的决策点，映射为 human-in-loop 工作流节点
 * - goal: 原始目标描述
 *
 * 默认开启 HTTP + Email 连接器策略；生成 sequential 工作流模板；
 * 评估规则集按 connectorSuccessRate>0.85 / humanCorrectionRate<0.15 配置。
 */
export async function generateHarnessBundle(
  taskEnvelope: TaskEnvelope
): Promise<HarnessBundlePackage> {
  const input = (taskEnvelope.input || {}) as Record<string, unknown>
  const actions = Array.isArray(input.actions)
    ? (input.actions as string[]).filter((a): a is string => typeof a === "string")
    : []
  const humanGates = Array.isArray(input.humanGates)
    ? (input.humanGates as string[]).filter((g): g is string => typeof g === "string")
    : []
  const goal = typeof input.goal === "string" ? input.goal : taskEnvelope.actionType

  const workspaceId = taskEnvelope.workspaceId
  const agentId = taskEnvelope.agentId
  const industryId = taskEnvelope.industryId
  const automationLevel = taskEnvelope.automationLevel
  const riskLevel = taskEnvelope.riskLevel
  const now = new Date().toISOString()

  // 1. 按 actions 从 Industry Pack / Skill 表中匹配技能
  const skillBindings: SkillBinding[] = []
  const skillIds: string[] = []
  const existingSkills = await prisma.skill.findMany({
    where: { workspaceId, status: "active" },
  })

  for (const action of actions) {
    const normalizedAction = action.toLowerCase()
    const matched = existingSkills.find((skill) => {
      const name = skill.name.toLowerCase()
      const category = skill.category.toLowerCase()
      return (
        skill.id === action ||
        name === normalizedAction ||
        category === normalizedAction ||
        name.includes(normalizedAction) ||
        normalizedAction.includes(name)
      )
    })

    if (matched && !skillIds.includes(matched.id)) {
      skillIds.push(matched.id)
      skillBindings.push({
        bindingId: `sb-${agentId}-${matched.id}`,
        skillId: matched.id,
        targetType: "agent",
        targetId: agentId,
        version: matched.version || "1.0.0",
      })
    }
  }

  // 2. HTTP + Email 连接器默认开启（不存在则自动创建）
  const connectorPolicies: ConnectorPolicy[] = []
  const connectorIds: string[] = []
  const defaultConnectors = [
    { key: "http", name: "HTTP 连接器", emoji: "🌐", riskLevel: "low" as RiskLevel, scopes: ["read", "write"] },
    { key: "email", name: "邮件连接器", emoji: "📧", riskLevel: "medium" as RiskLevel, scopes: ["read", "write"] },
  ]

  for (const cfg of defaultConnectors) {
    let connector = await prisma.connector.findFirst({
      where: {
        workspaceId,
        OR: [
          { name: { contains: cfg.name, mode: "insensitive" } },
          { category: { equals: cfg.key, mode: "insensitive" } },
        ],
      },
    })

    if (!connector) {
      connector = await prisma.connector.create({
        data: {
          id: `conn-${cfg.key}-${crypto.randomUUID()}`,
          workspaceId,
          name: cfg.name,
          iconEmoji: cfg.emoji,
          description: cfg.key === "http" ? "通用 HTTP API 调用连接器" : "邮件收发连接器",
          status: "available",
          category: cfg.key,
          permissions: JSON.stringify(cfg.scopes),
          usedByAgents: "[]",
          source: "builtin",
        },
      })
    }

    connectorIds.push(connector.id)
    connectorPolicies.push({
      policyId: `cp-${agentId}-${connector.id}`,
      connectorId: connector.id,
      allowedScopes: cfg.scopes,
      riskLevel: cfg.riskLevel,
      requiresApproval: cfg.key === "email",
      version: connector.version || "1.0.0",
    })
  }

  // 3. 构建 sequential 工作流，humanGates 映射为 human-in-loop 节点
  const nodes: Array<Record<string, unknown>> = []
  const edges: Array<Record<string, unknown>> = []

  const startNodeId = "start"
  nodes.push({ id: startNodeId, kind: "noop", config: { label: "开始", agentId, industryId } })
  let prevNodeId = startNodeId

  for (let i = 0; i < skillBindings.length; i++) {
    const binding = skillBindings[i]
    const nodeId = `skill-${i}`
    nodes.push({
      id: nodeId,
      kind: "skill",
      config: {
        skillId: binding.skillId,
        capabilityId: binding.skillId,
        agentId,
        industryId,
      },
    })
    edges.push({ id: `e-${prevNodeId}-${nodeId}`, source: prevNodeId, target: nodeId })
    prevNodeId = nodeId
  }

  for (let i = 0; i < humanGates.length; i++) {
    const gate = humanGates[i]
    const nodeId = `human-${i}`
    nodes.push({
      id: nodeId,
      kind: "human-approval",
      config: {
        label: gate,
        description: gate,
        agentId,
        industryId,
      },
    })
    edges.push({ id: `e-${prevNodeId}-${nodeId}`, source: prevNodeId, target: nodeId })
    prevNodeId = nodeId
  }

  const endNodeId = "end"
  nodes.push({ id: endNodeId, kind: "noop", config: { label: "结束", agentId, industryId } })
  edges.push({ id: `e-${prevNodeId}-${endNodeId}`, source: prevNodeId, target: endNodeId })

  const workflowName = goal.length > 20 ? `${goal.slice(0, 20)}…` : goal
  const workflowTemplate: WorkflowTemplate = {
    templateId: `wf-${crypto.randomUUID()}`,
    name: `${workflowName} 工作流`,
    description: goal,
    nodes,
    edges,
    version: "1.0.0",
  }

  // 4. AgentPolicy
  const agentPolicy: AgentPolicy = {
    policyId: `ap-${agentId}`,
    agentId,
    canDo: [goal, ...actions],
    cannotDo: humanGates.length > 0 ? humanGates.map((g) => `未经审批: ${g}`) : ["越权操作"],
    automationLevel,
    bindSkills: skillIds,
    bindConnectors: connectorIds,
    memoryPermission: "read-write",
    version: "1.0.0",
  }

  // 5. ContextPolicy（含 industryId 注入的 systemPrompt）
  const systemPrompt = buildWizardSystemPrompt(industryId, goal, actions, humanGates)
  const contextPolicy: ContextPolicy & { systemPrompt: string } = {
    policyId: `ctx-${agentId}`,
    maxTokens: 200000,
    compressionThreshold: 150000,
    compressionStrategy: "hybrid",
    recentMessageCount: 20,
    version: "1.0.0",
    systemPrompt,
  }

  // 6. MemoryPolicy（short 类型默认开启）
  const memoryPolicy: MemoryPolicy = {
    policyId: `mp-${agentId}`,
    shortTermTtl: 3600,
    midTermTtl: 86400,
    longTermRetention: "forever",
    retrievalStrategy: "hybrid",
    topK: 20,
    version: "1.0.0",
  }

  // 7. EvalRuleSet（connectorSuccessRate>0.85, humanCorrectionRate<0.15）
  const evalRuleSet: EvalRuleSet = {
    ruleSetId: `ers-${agentId}`,
    failureRateThreshold: 0.15,
    evaluationWindowHours: 72,
    minSampleSize: 5,
    connectorSuccessRateFloor: 0.85,
    version: "1.0.0",
  }

  const bundle: HarnessBundle & { contextPolicy: ContextPolicy & { systemPrompt: string } } = {
    bundleId: `hb-${agentId}`,
    workspaceId,
    version: "1.0.0",
    workflowTemplates: [workflowTemplate],
    agentPolicies: [agentPolicy],
    skillBindings,
    contextPolicy,
    memoryPolicy,
    connectorPolicies,
    evalRuleSet,
    createdAt: now,
    updatedAt: now,
  }

  return {
    bundle,
    dbBindings: {
      skillIds,
      connectorIds,
      workflowData: {
        name: workflowTemplate.name,
        description: workflowTemplate.description,
        nodes,
        edges,
      },
    },
  }
}

function buildWizardSystemPrompt(
  industryId: string,
  goal: string,
  actions: string[],
  humanGates: string[]
): string {
  return `你是 HermesClaw 的 AI 数字员工，服务于「${industryId}」行业。
核心任务：${goal}
可自动执行动作：${actions.join("、") || "无"}
必须人工审批的决策：${humanGates.join("、") || "无"}
请严格遵守自动化等级与人工审批边界；遇到不确定或超出授权范围的情况，必须请求人类确认，禁止擅自执行高危动作。`
}
