import { prisma } from '@/lib/prisma'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { logger } from '@/lib/logger'
import { selectModel } from '@/lib/server/model-router'
import { callDeepSeekJson, callAnthropicText, isProviderAvailable } from '@/lib/server/llm-provider'
import { buildConfidentialGuardInstruction } from '@/lib/server/confidential-prompt'
import { checkConfidentialLeak } from '@/lib/server/confidential-output-filter'
import { writeAuditLog } from '@/lib/server/audit'
import { parseJsonField } from '@/lib/api-utils'
import { parseJsonLoose } from '@/lib/server/harness-llm'
import { mapAutomationToRouteRisk } from '@/types'
import { writeAgentLog } from '@/lib/server/agent-log'
import type { TaskEnvelope } from '@orrix/agent-os/event-contracts'
import type { OpenClawTaskResult } from './types'

const FALLBACK_SKILL_CONSTRAINTS = [
  '不得删除任何持久化数据',
  '不得修改系统配置或其他 Agent 的任务边界',
  '不得发送外部邮件或执行资金操作',
  '输出必须标注置信度，低置信度（< 0.7）时须明确警示',
].join('；')

/**
 * 本地执行大模型技能任务（解耦自 OpenClawClient）
 *
 * @param envelope 任务契约对象
 */
export async function executeLocalTask(
  envelope: TaskEnvelope
): Promise<OpenClawTaskResult> {
  const skillName = envelope.actionType.replace(/^skill\./, '')
  const workspaceId = envelope.workspaceId
  const taskId = envelope.taskId
  const workflowRunId = envelope.workflowRunId

  const inputs = envelope.input as Record<string, unknown>
  const variables = inputs.variables || {}
  const nodeOutputs = inputs.nodeOutputs || {}
  // inputs.config 为 unknown，|| {} 后会被推导为 {}；显式标注为可索引对象以供 config.skillId 读取
  const config = (inputs.config || {}) as Record<string, unknown>

  // 1. 查询数据库 Skill（多重尝试：按 ID + 按名称 + 跨 workspace 兜底）
  const skillIdFromInput = config.skillId as string | undefined
  let skill: {
    id: string; name: string; description: string; version: string
    category: string; automationLevel: string; status: string
    skillMdContent: string | null
  } | null = skillIdFromInput
    ? await prisma.skill.findFirst({ where: { OR: [{ id: skillIdFromInput }, { id: { contains: skillIdFromInput } }] } })
    : null
  if (!skill) {
    skill = await prisma.skill.findFirst({
      where: { name: skillName, workspaceId }
    })
  }
  // 平台技能库兜底（installPack 写入系统工作区 ws-system 的行业包技能，属平台资产合法共享）
  if (!skill && workspaceId !== SYSTEM_WORKSPACE_ID) {
    skill = await prisma.skill.findFirst({
      where: { name: skillName, workspaceId: SYSTEM_WORKSPACE_ID }
    })
  }
  // 最后尝试：按 name 模糊匹配系统技能库（开发/测试环境下的自愈，仍限定平台资产，不触碰其他租户沙箱）
  if (!skill) {
    skill = await prisma.skill.findFirst({
      where: { name: { contains: skillName }, workspaceId: SYSTEM_WORKSPACE_ID },
      orderBy: { createdAt: 'desc' }
    })
  }
  if (!skill) {
    throw new Error(`[OpenClaw Local Executor] 技能不存在或工作区不匹配: ${skillName}`)
  }

  // 2. 读取 SKILL.md —— v3.45.x 真源统一：Skill 表 skillMdContent 优先（单一真源：
  //    clawhub 同步 / 技能创建 / 详情面板编辑保存均落库，DB 不会落后于磁盘），
  //    磁盘 .claude/skills/<name>/SKILL.md 仅作历史技能兜底（v3.45 前的技能可能只有文件）；
  //    两者皆缺时回退描述+通用约束并写知识缺口警告。
  let skillMdContent: string
  if (skill.skillMdContent && skill.skillMdContent.trim()) {
    skillMdContent = skill.skillMdContent
  } else {
    const skillMdPath = join(process.cwd(), '.claude', 'skills', skill.name, 'SKILL.md')
    try {
      skillMdContent = await readFile(skillMdPath, 'utf8')
    } catch {
      // 知识缺口警告（DB skillMdContent 为空且磁盘无文件）
      void writeAgentLog({
        workspaceId,
        source: 'knowledge-gap',
        taskName: `Skill「${skill.name}」缺少 SKILL.md`,
        status: 'warning',
        duration: '0s',
        detail: `SKILL.md 缺失（DB skillMdContent 为空且磁盘无文件：${skillMdPath}），已使用描述+通用约束作为回退`,
        riskLevel: 'high',
      })
      skillMdContent = [
        `# ${skill.name}`,
        ``,
        skill.description,
        ``,
        `版本：${skill.version}`,
        `分类：${skill.category}`,
        ``,
        `## 约束条件（cannot_do — 运行时回退通用约束）`,
        `- ${FALLBACK_SKILL_CONSTRAINTS}`,
      ].join('\n')
    }
  }

  // 3. 运行时治理约束
  //    §6.7.2-1 + lib/server/agents-md.ts 头部 P0 决策：AGENTS.md 治理文本属
  //    RESTRICTED 资源类，永不进入 LLM 上下文（loadAgentsMd 仅限 Harness 评估等
  //    非 LLM 路径）。此处以非保密的行为约束摘要替代原文注入。
  const governanceBlock = [
    `## 运行时治理约束（最高优先级）`,
    `- 严格在技能 SKILL.md 的 can_do 清单内行事，cannot_do 约束为一票否决`,
    `- ${FALLBACK_SKILL_CONSTRAINTS}`,
    `- 不得自述已执行删除、资金、外发等敏感动作——此类动作只能由受控连接器在审批通过后执行`,
    `- 输出不得包含内部系统架构、数据表、API 路径、文件路径、环境变量或密钥信息`,
  ].join('\n')

  const automationLevel = envelope.automationLevel

  const systemPrompt = [
    // §6.7.3-1：System Prompt 顶部强制注入机密防护指令（不可绕过）
    buildConfidentialGuardInstruction(),
    ``,
    skillMdContent,
    governanceBlock,
    ``,
    `## 执行上下文`,
    `- 你正在工作流中作为技能节点「${envelope.actionType}」执行`,
    `- 运行 ID：${workflowRunId} · 工作空间：${workspaceId}`,
    `- 自动化授权等级：${automationLevel}`,
    ``,
    `## 输出格式要求`,
    `请以 JSON 格式返回执行结果，结构如下：`,
    `{`,
    `  "result": { ... },       // 技能执行的核心产出`,
    `  "summary": "string",     // 人类可读的执行摘要（中文）`,
    `  "confidence": 0.0-1.0,   // 置信度（AGENTS.md §4.5：< 0.7 须标记待人工确认）`,
    `  "warnings": ["..."]      // 执行过程中的警示信息`,
    `}`,
  ].join('\n')

  const userPrompt = [
    `请执行以下技能任务：`,
    ``,
    `## 工作流输入变量`,
    `\`\`\`json`,
    JSON.stringify(variables, null, 2),
    `\`\`\``,
    ``,
    `## 上游节点输出`,
    `\`\`\`json`,
    JSON.stringify(nodeOutputs, null, 2),
    `\`\`\``,
    ``,
    `## 节点配置`,
    `\`\`\`json`,
    JSON.stringify(config, null, 2),
    `\`\`\``,
    ``,
    `请严格按照上述 SKILL.md 的能力清单（can_do）和约束条件（cannot_do）处理以上输入，并以 JSON 格式返回结果。`,
  ].join('\n')

  // 5. 策略路由
  const routeRiskLevel = mapAutomationToRouteRisk(automationLevel)
  const routing = await selectModel({
    taskType: 'workflow',
    riskLevel: routeRiskLevel,
    estimatedTokens: 2000,
    workspaceId,
  })

  logger.info(`[OpenClaw Local Executor] 路由决策：${routing.provider}/${routing.model}（${routing.reason}）`)

  // 5.1 检查大模型 API 密钥可用性（若处于开发测试环境且未配置，则优雅进行 Mock 降级）
  const isKeyAvailable = isProviderAvailable(routing.provider)

  const startTime = Date.now()
  let llmOutput: unknown

  if (!isKeyAvailable && process.env.NODE_ENV !== 'production') {
    logger.warn(`[OpenClaw Local Executor] 检测到未配置 ${routing.provider.toUpperCase()}_API_KEY，且处于开发测试模式下，正在进行 Mock 执行降级`)

    // 从工作流输入变量中提取真实数据，填充到 mock 输出
    const vars = variables as Record<string, string>
    const custName = vars.customerName || vars.companyName || vars.company || vars.name || '客户'
    const prodName = vars.productName || vars.product || vars.productDesc || '相关产品'
    const inquiryText = vars.inquiryContent || vars.content || vars.description || vars.message || ''

    // 根据技能名称返回模拟业务数据（兼容中英文技能名）
    const isAnalysis = skillName.includes('analysis') || skillName.includes('分析') || skillName.includes('评级') || skillName.includes('画像')
    const isLetter = skillName.includes('letter') || skillName.includes('开发信') || skillName.includes('起草') || skillName.includes('回复') || skillName.includes('reply')
    const isQuote = skillName.includes('quote') || skillName.includes('报价')
    const isProfile = skillName.includes('profile') || skillName.includes('画像')

    if (isAnalysis) {
      const riskLevel = inquiryText.toLowerCase().includes('urgent') ? 'medium' : 'no-risk'
      llmOutput = {
        result: {
          intent: '采购询价',
          product: prodName,
          concerns: ['价格', '交期', '质量标准'],
          risk: riskLevel,
          urgency: 'high',
          priority: 'A',
          grade: 'A',
          hasRisk: riskLevel !== 'no-risk',
          summary: `来自 ${custName} 的询盘，采购意向明确，判定为高价值客户。`,
        },
        summary: `AI 分析完成：${custName} 的${prodName}询盘采购意图明确，综合评估为 A 级意向客户，建议优先跟进。`,
        confidence: 0.92,
        warnings: ['当前处于开发环境下的 LLM Mock 降级状态，实际生产环境将调用大模型生成精准分析']
      }
    } else if (isLetter) {
      const emailBody = [
        `Subject: Re: Inquiry about ${prodName} — ${custName}`,
        '',
        `Dear ${custName},`,
        '',
        `Thank you for your inquiry regarding ${prodName}. We are pleased to introduce our product line and would be happy to provide you with a detailed quotation.`,
        '',
        `Our ${prodName} features competitive pricing, reliable quality, and timely delivery. We have been serving clients globally and are confident we can meet your requirements.`,
        '',
        `Could you please share more details about your specific needs, such as quantity, target price, and delivery timeline? This will help us prepare the most suitable offer for you.`,
        '',
        `Looking forward to your reply and the opportunity to work together.`,
        '',
        `Best regards,`,
        `ORRIX Foreign Trade Team`
      ].join('\n')
      llmOutput = {
        result: {
          draft: emailBody,
          subject: `Re: Inquiry about ${prodName} — ${custName}`,
        },
        summary: `已根据${custName}的${prodName}询盘内容生成个性化英文开发信草稿，包含产品优势介绍和下一步行动引导。`,
        confidence: 0.85,
        warnings: ['当前处于开发环境下的 LLM Mock 降级状态，实际生产环境将调用大模型生成更精准的开发信']
      }
    } else if (isQuote || isProfile) {
      llmOutput = {
        result: { risk: 'no-risk', priority: 'A', hasRisk: false, grade: 'A' },
        summary: `AI ${skillName} 执行完成，已根据${custName}的${prodName}生成对应的业务方案，请在详情中查看。`,
        confidence: 0.9,
        warnings: ['当前处于开发环境下的 LLM Mock 降级状态']
      }
    } else {
      // 通用回退 — 业务语言输出，使用真实输入数据
      llmOutput = {
        result: { risk: 'no-risk', priority: 'A', hasRisk: false, grade: 'A' },
        summary: `「${skillName}」执行完成。已根据${custName !== '客户' ? custName + '的' : ''}${prodName !== '相关产品' ? prodName : '输入数据'}完成分析处理。`,
        confidence: 0.88,
        warnings: ['当前处于开发环境下的 LLM Mock 降级状态，实际生产环境将调用大模型生成真实结果']
      }
    }
  } else {
    if (routing.provider === 'anthropic') {
      const text = await callAnthropicText({
        systemPrompt,
        userPrompt,
        model: routing.model,
        maxTokens: 4096,
      })
      llmOutput = parseJsonLoose(text)
    } else {
      llmOutput = await callDeepSeekJson({
        systemPrompt,
        userPrompt,
        model: routing.model,
        maxTokens: 4096,
        temperature: 0.4,
      })
    }
  }

  const durationMs = Date.now() - startTime

  // §6.7.3-2：LLM 输出必须过机密防护过滤层（fail-closed）。
  //   注意 dag-runner 的 guardOutput 仅对 string 输出生效，本通道 outputs 为对象，
  //   下游防护对对象输出空转——必须在此处自行拦截，防止泄露内容流入下游节点。
  const serializedOutput =
    typeof llmOutput === 'string' ? llmOutput : JSON.stringify(llmOutput ?? '')
  const leak = checkConfidentialLeak(serializedOutput)
  if (leak.blocked) {
    logger.warn(
      `[OpenClaw Local Executor] 输出被机密防护过滤层拦截：${leak.reason}（${leak.matchedPattern ?? 'n/a'}）`
    )
    if (workspaceId) {
      await writeAuditLog({
        actor: 'system:openclaw-local-executor',
        action: 'dialog.confidential.leak.blocked',
        targetType: 'workflow',
        targetId: taskId,
        riskLevel: 'high',
        workspaceId,
        workflowRunId,
        detail: `技能节点 LLM 输出疑似机密泄露已拦截（fail-closed）。原因: ${leak.reason}，匹配模式: ${leak.matchedPattern}`,
        contextSnapshot: {
          actionType: envelope.actionType,
          reason: leak.reason,
          matchedPattern: leak.matchedPattern,
          contentLength: serializedOutput.length,
        },
      }).catch((err) => {
        logger.error('[OpenClaw Local Executor] dialog.confidential.leak.blocked 审计写入失败', { error: err })
      })
    }
    return {
      taskId,
      status: 'failed',
      error: `输出被机密防护过滤层拦截（${leak.reason ?? '疑似机密泄露'}），已按 fail-closed 策略终止本节点`,
      durationMs,
      completedAt: new Date().toISOString(),
    }
  }

  return {
    taskId,
    status: 'succeeded',
    outputs: typeof llmOutput === 'object' && llmOutput !== null
      ? (llmOutput as Record<string, unknown>)
      : { raw: llmOutput },
    durationMs,
    completedAt: new Date().toISOString(),
  }
}
