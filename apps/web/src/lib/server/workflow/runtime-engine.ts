// TIMEOUT STRATEGY NOTE:
// In-process setTimeout is NOT used for timeout enforcement — Vercel Serverless
// functions do not guarantee timer execution after request completion.
// Timeout enforcement is delegated to /api/cron/workflow-timeout (runs every 5 min).
// MAX_WORKFLOW_RUN_DURATION_MS and DEFAULT_STEP_TIMEOUT_MS are used by the Cron job.

import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import type { WriteAuditLogInput } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { Prisma, WorkflowRun, StepRun } from "@/generated/prisma-v3/client"
import type { EmailAddress, EmailAttachment } from "@/lib/server/connectors/email-connector"
import { randomUUID } from 'crypto'
import { topoSortFlat } from './utils/topo-sort'
import {
  ToolGrantMissingException,
  GuardrailError,
  GuardrailViolationError
} from "@/lib/server/exceptions"
import { BudgetExhaustedError } from "@/lib/server/invite/budget-guard"
import { emitEvent, createExecutionEvent } from "@orrix/agent-os/adapter"

function resolveEngineDeps(deps?: RuntimeEngineDeps) {
  const activeDeps = deps || defaultDeps
  const activeWriteAuditLog = activeDeps.writeAuditLog || writeAuditLog
  return { activeDeps, activeWriteAuditLog }
}

// 1. 顶层常量
export { RUNTIME_ENGINE_CONTRACT_VERSION as RUNTIME_ENGINE_VERSION } from "@/lib/server/contract-versions"
export const DEFAULT_STEP_TIMEOUT_MS = 60 * 1000          // 单步默认 60s 超时
export const MAX_PARALLEL_STEPS = 10                       // 并行最多 10 个步骤
export const MAX_WORKFLOW_RUN_DURATION_MS = 30 * 60 * 1000 // 单次 Run 最长 30 分钟
export const STEP_RETRY_DELAY_MS = 3000                    // 步骤重试间隔 3s
export const MAX_STEP_RETRIES = 3                          // 步骤最大重试次数
export const WORKFLOW_HEARTBEAT_INTERVAL_MS = 10 * 1000    // 心跳检测间隔 10s
// T-C2: 心跳停更判死阈值 —— 超过该时长未续期即视为执行体死亡（cron 侧击落依据）。
// 取心跳间隔的 12 倍，容忍瞬时 DB 抖动；引擎侧每轮循环 + 长步骤内定时器双路续期。
export const RUN_HEARTBEAT_STALE_MS = 120 * 1000

// 支持的节点类型列表
export const SUPPORTED_NODE_TYPES = [
  'agent-call',
  'skill-call',
  'connector-call',
  'condition',
  'human-approval',
  'merge',
  'branch',
  'delay',
  'noop',
  'agent',
  'skill',
  'connector'
]

export function mapNodeType(rawType: string): string {
  if (rawType === 'skill') return 'skill-call'
  if (rawType === 'agent') return 'agent-call'
  if (rawType === 'connector') return 'connector-call'
  // data-write（如抽卡选片落库）：数据写入由对应 REST API 承载（shots/select），
  // DAG 节点仅作流程声明 → 映射 noop 直通
  // task（内部动作声明，如 schedule-performance-snapshots）：执行引擎无对应 executor，
  // 动作由 REST API 层承载（analytics/fetch、feedback/evaluate）→ 同样 noop 直通
  if (rawType === 'data-write' || rawType === 'task') return 'noop'
  return rawType
}

// 2. 错误类型
export class WorkflowRunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Workflow run not found: ${runId}`)
    this.name = 'WorkflowRunNotFoundError'
  }
}

export class StepRunNotFoundError extends Error {
  constructor(stepId: string) {
    super(`Step run not found: ${stepId}`)
    this.name = 'StepRunNotFoundError'
  }
}

export class WorkflowRunTimeoutError extends Error {
  constructor(runId: string) {
    super(`Workflow run ${runId} timed out`)
    this.name = 'WorkflowRunTimeoutError'
  }
}

export class WorkflowNodeNotSupportedError extends Error {
  constructor(nodeType: string) {
    super(`Unsupported workflow node type: ${nodeType}`)
    this.name = 'WorkflowNodeNotSupportedError'
  }
}

export class ParallelLimitExceededError extends Error {
  constructor(count: number, limit: number) {
    super(`Parallel execution count ${count} exceeds limit: ${limit}`)
    this.name = 'ParallelLimitExceededError'
  }
}

export class WorkflowRunAlreadyCompletedError extends Error {
  constructor(runId: string, status: string) {
    super(`Workflow run ${runId} is already in a completed state: ${status}`)
    this.name = 'WorkflowRunAlreadyCompletedError'
  }
}

// T-C2: run 已被 cron 判死（或人工取消）后，执行体检测到状态漂移并自我终止
export class WorkflowRunKilledError extends Error {
  constructor(runId: string, status: string) {
    super(`Workflow run ${runId} was externally terminated (status: ${status})`)
    this.name = 'WorkflowRunKilledError'
  }
}

// 3. 依赖接口
export interface RuntimeEngineDeps {
  writeAuditLog: (input: WriteAuditLogInput) => Promise<void>
  callAgent?: (agentId: string, input: Record<string, unknown>, opts?: {
    workspaceId: string
    timeoutMs?: number
  }) => Promise<Record<string, unknown>>
  callCapability?: (capabilityId: string, input: Record<string, unknown>, opts?: {
    workspaceId: string
    version?: string
    timeoutMs?: number
    industryId?: string
  }) => Promise<Record<string, unknown>>
  evaluateCondition?: (condition: string, context: Record<string, unknown>) => boolean
  requestHumanApproval?: (stepId: string, context: Record<string, unknown>) => Promise<boolean>
}

// 默认依赖配置，用于生产运行时环境
export const defaultDeps: RuntimeEngineDeps = {
  writeAuditLog,
  callAgent: async (agentId, input, opts) => {
    const { executeAgentAction } = await import('@/lib/server/agent-execute-service')
    const action = (input.instruction as string) || (input.action as string) || ''
    // P1-8 修复：移除自愈逻辑（AGENTS.md §2.1/§4.2），agentId 缺失直接抛错，禁止绕过治理闭环
    if (!agentId) {
      throw new Error('agentId 缺失，无法执行 agent 调用。请在「行业包管理」页面重新安装行业包。')
    }
    // P1-8 修复：移除 agent 不存在时的自愈加载（AGENTS.md §2.1/§4.2），直接验证存在性
    const agentExists = await prisma.agent.findUnique({ where: { id: agentId } })
    if (!agentExists) {
      throw new Error(`智能体 ${agentId} 不存在。请在「行业包管理」页面重新安装行业包。`)
    }
    // P1-8 增强：workspace 归属校验 — 禁止跨 workspace 调用 agent
    const expectedWorkspaceId = opts?.workspaceId || ''
    if (expectedWorkspaceId && agentExists.workspaceId !== expectedWorkspaceId) {
      throw new Error(`智能体 ${agentId} 不属于 workspace ${expectedWorkspaceId}，跨 workspace 调用被拒绝`)
    }
    // P1-8 增强：agent status 校验 — inactive/rolled-back/draft 状态不可执行
    if (agentExists.status === 'rolled-back' || agentExists.status === 'inactive') {
      throw new Error(`智能体 ${agentId} 当前状态为 ${agentExists.status}，不可执行`)
    }
    const result = await executeAgentAction({
      agentId,
      workspaceId: opts?.workspaceId || '',
      action,
    })
    return result as Record<string, unknown>
  },
  callCapability: async (capabilityId, input, opts) => {
    // 兼容 scoped / unscoped ID：依次尝试多种匹配模式
    let isSkill = await prisma.skill.findUnique({ where: { id: capabilityId } })
    if (!isSkill && !capabilityId.includes(':') && opts?.workspaceId) {
      // 尝试 scoped 版本：workspaceId:capabilityId（无 workspaceId 时 fail-closed，不猜默认值）
      const scopedId = `${opts.workspaceId}:${capabilityId}`
      isSkill = await prisma.skill.findUnique({ where: { id: scopedId } })
    }
    if (!isSkill && capabilityId.includes(':')) {
      // 尝试 unscoped 版本（去掉前缀）
      const unscopedId = capabilityId.split(':').pop()!
      isSkill = await prisma.skill.findUnique({ where: { id: unscopedId } })
    }
    if (isSkill) {
      const { executeSkillNode } = await import('./skill-executor')
      const node = { id: 'temp-node', config: { skillId: capabilityId } }
      // 优先从 opts.industryId 取，其次从 input 中取
      const resolvedIndustryId = opts?.industryId as string
        || (input.industryId as string)
      // P1-8 修复：移除硬编码 'foreign-trade'（AGENTS.md §2.3），industryId 缺失时抛错
      if (!resolvedIndustryId) {
        throw new Error(`industryId 缺失，无法执行技能 ${capabilityId}。请确保工作流配置了正确的行业包。`)
      }
      // 构建完整的 WorkflowRunContext，确保 executeSkillNode 需要的所有字段都有值
      // 修复 "Cannot read properties of undefined (reading 'agentId')" 错误
      const ctx = {
        workspaceId: opts?.workspaceId || '',
        industryId: resolvedIndustryId,
        runId: (input.workflowRunId as string) || `run-temp-${capabilityId}`,
        workflowId: (input.workflowId as string) || capabilityId,
        variables: (input.variables as Record<string, unknown>) || {},
        nodeOutputs: (input.nodeOutputs as Record<string, unknown>) || {},
        trigger: 'manual' as const,
        actor: 'system',
        depth: 0,
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- temp-node 缺少 WorkflowNode 必填的 kind/name 字段，属临时节点形态
      const result = await executeSkillNode(node as any, ctx)
      if (result.status === 'failed') {
        throw new Error(result.error || 'Skill execution failed')
      }
      return result.output || {}
    }

    // P1-8 修复：移除技能不存在时的自愈加载（AGENTS.md §2.1/§4.2），直接抛错，禁止绕过治理闭环
    if (capabilityId !== 'built-in.email') {
      throw new Error(
        `技能「${capabilityId}」在数据库中不存在。` +
        `请在「行业包管理」页面重新安装行业包，或运行 pnpm tsx prisma/seed-ft-skills.ts 初始化技能数据。`
      )
    }

    // built-in.email 连接器
    const { sendEmail } = await import('../connectors/email-connector')
    const emailInput = {
      connectorId: capabilityId,
      workspaceId: opts?.workspaceId || '',
      from: (input.from as EmailAddress),
      to: (input.to as EmailAddress[]),
      cc: (input.cc as EmailAddress[]),
      subject: (input.subject as string) || '',
      bodyHtml: (input.bodyHtml as string) || '',
      bodyText: (input.bodyText as string),
      attachments: (input.attachments as EmailAttachment[]),
      templateId: (input.templateId as string),
      templateVariables: (input.templateVariables as Record<string, string>),
      agentId: (input.agentId as string),
      taskId: (input.taskId as string),
      leaseToken: (input.leaseToken as string),
      injectUnsubscribeLink: (input.injectUnsubscribeLink as boolean),
      unsubscribeUrl: (input.unsubscribeUrl as string),
      workflowRunId: (input.workflowRunId as string),
    }
    const result = await sendEmail(emailInput)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- SendEmailResult 为 interface，缺 Record 索引签名，无法直接断言为 Record<string, unknown>
    return result as any
  }
}

// 内部辅助函数：处理失败工作流状态与审计
async function failWorkflowRunAndAudit(
  runId: string,
  workflowId: string,
  workspaceId: string,
  errorMessage: string,
  errorCode: string,
  failedStepId: string | undefined,
  activeWriteAuditLog: (input: WriteAuditLogInput) => Promise<void>
) {
  try {
    // T-C2: 条件化回写 —— 仅当 run 仍处于活跃态时才标记失败，
    // 防止执行体把已被 cron 判死 / 人工取消的 run 复活（空中击落竞态）
    await prisma.workflowRun.updateMany({
      where: { runId, status: { in: ['running', 'waiting'] } },
      data: {
        status: 'failed',
        errorMessage,
        completedAt: new Date()
      }
    })
  } catch (dbErr) {
    console.error(`[runtime-engine] CRITICAL: Failed to update WorkflowRun ${runId} to failed status:`, dbErr)
  }

  try {
    await activeWriteAuditLog({
      actor: 'system',
      action: 'workflow.run.error', // changed from failed to error to align with dag-engine / high risk
      targetType: 'workflow',
      targetId: workflowId,
      detail: `Workflow run ${runId} failed: ${errorMessage}`,
      riskLevel: 'high',
      workspaceId,
      contextSnapshot: { runId, errorCode, failedStepId },
      workflowRunId: runId
    })
  } catch (auditErr) {
    console.error(`[runtime-engine] CRITICAL: failed to write AuditLog for workflow run error`, auditErr)
  }
}

// T-C2 心跳辅助：run / step 存活续期。
// updateMany 均带 status 过滤 —— 对已判死的 run/step 写心跳是 no-op，
// 保证心跳永远不会让已死亡的记录"复活"。
async function touchRunHeartbeat(runId: string): Promise<void> {
  try {
    await prisma.workflowRun.updateMany({
      where: { runId, status: 'running' },
      data: { lastHeartbeatAt: new Date() },
    })
  } catch {
    // 心跳失败不阻断业务执行（判死由 cron 侧的 stale 阈值兜底）
  }
}

async function touchStepHeartbeat(step: { stepId: string; runId: string }): Promise<void> {
  try {
    await prisma.stepRun.updateMany({
      where: { stepId: step.stepId, status: 'running' },
      data: { lastHeartbeatAt: new Date() },
    })
    await touchRunHeartbeat(step.runId)
  } catch {
    // 同上，静默
  }
}

// 运行时节点/边形态（Workflow.nodes / Workflow.edges JSON 反序列化）
interface RuntimeWorkflowNode {
  id: string
  kind?: string
  name?: string
  config?: Record<string, unknown>
}

/** agent-call 节点的 config 形态（多 Agent 协同编排分支使用） */
type AgentCallNodeConfig = {
  subAgentIds?: string[]
  agentId?: string
  orchestrationMode?: 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'
  goal?: string
}

/** condition 节点的 config 形态（内置条件匹配分支使用） */
type ConditionNodeConfig = {
  variable?: string
  expected?: string
  expression?: string
}

// 4. startWorkflowRun
export async function startWorkflowRun(
  input: {
    workflowId: string
    workspaceId: string
    mode?: 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'
    inputContext?: Record<string, unknown>
    triggeredBy?: string
    triggerType?: 'manual' | 'scheduled' | 'event' | 'agent-dispatch'
    agentId?: string
    sessionId?: string
    workflowRunId?: string
  },
  deps?: RuntimeEngineDeps
): Promise<WorkflowRun> {
  const { activeDeps, activeWriteAuditLog } = resolveEngineDeps(deps)

  // 0. 幂等查重：检查是否已存在该 taskId 的运行记录
  const taskId = (input as { taskId?: string }).taskId || (input.inputContext?.taskId as string)
  // 需要使用实际 DB 中的 workflow ID（可能是 scoped 格式如 default:xxx），
  // 而非前端传入的原始 ID（如 inquiry-followup）
  const resolvedWorkflowId = `${input.workspaceId}:${input.workflowId}`
  if (taskId) {
    const existing = await prisma.workflowRun.findFirst({
      where: {
        workspaceId: input.workspaceId,
        OR: [
          { workflowId: input.workflowId },
          { workflowId: resolvedWorkflowId },
        ]
      }
    })
    if (existing) {
      try {
        const parsedInput = JSON.parse(existing.input)
        if (parsedInput.taskId === taskId || existing.runId === taskId) {
          return existing
        }
      } catch {}
      const contextObj = existing.inputContext as Record<string, unknown>
      if (contextObj && contextObj.taskId === taskId) {
        return existing
      }
    }
  }

  // 1. 加载 Workflow 定义
  const workflow = await prisma.workflow.findFirst({
    where: {
      OR: [
        { id: input.workflowId },
        { id: `${input.workspaceId}:${input.workflowId}` }
      ]
    }
  })
  if (!workflow) {
    throw new Error(`Workflow not found: ${input.workflowId}`)
  }

  let nodes = JSON.parse(workflow.nodes) as RuntimeWorkflowNode[]
  const edges = JSON.parse(workflow.edges) as { from: string; to: string; when?: string }[]
  // P1-8 修复：移除硬编码 'foreign-trade'（AGENTS.md §2.3），使用 'default' 兜底
  const workflowIndustryId = workflow.industryId || 'default'

  // 自愈补丁：若检测到通用业务的条件分支节点（check-risk）缺少变量与匹配项配置，在内存中动态帮其对齐，防止报错
  nodes = nodes.map(node => {
    if (node.id === 'check-risk' && (node.config?.nodeType === 'condition' || node.kind === 'condition') && (!node.config?.variable || !node.config?.expected)) {
      return {
        ...node,
        config: {
          ...node.config,
          variable: 'risk',
          expected: 'no-risk',
          trueBranch: 'no-risk',
          falseBranch: 'has-risk'
        }
      }
    }
    return node
  })

  // 自愈补丁 2：旧版 DB 节点可能缺少 agentId / capabilityId / industryId，
  // 在内存中动态补全，确保执行链路不因字段缺失而断路。
  nodes = nodes.map(node => {
    const updated = { ...node, config: { ...node.config } }
    // config 为 Record<string, unknown>，nodeType 读值先收窄为 string 再参与 ||，
    // 否则 unknown 的 truthy 分支会被推导为 {} 导致 mapNodeType 入参塌缩
    const rawType = (updated.config?.nodeType as string | undefined) || updated.kind
    const nodeType = mapNodeType(rawType as string)

    // skill / agent / connector 类型的节点：补全缺失 ID
    if (nodeType === 'skill-call' || nodeType === 'connector-call') {
      // 若已有 skillId 但没有 capabilityId，用 skillId 填充
      if (!updated.config.capabilityId && updated.config.skillId) {
        updated.config.capabilityId = updated.config.skillId
      }
      if (!updated.config.capabilityId && updated.config.connectorId) {
        updated.config.capabilityId = updated.config.connectorId
      }
    }
    if (nodeType === 'agent-call') {
      // agent 节点：若缺少 agentId，尝试从 DB 查找匹配的 agent
      if (!updated.config.agentId && workflowIndustryId) {
        // 用 industryId 做兜底查找
        updated.config._autoResolveAgent = true
      }
    }

    // 注入 industryId 到节点 config（供 skill-executor 使用）
    if (!updated.config.industryId) {
      updated.config.industryId = workflowIndustryId
    }

    return updated
  })

  // 2. 校验所有的 nodeType (或者 kind)
  for (const node of nodes) {
    const rawType = (node.config?.nodeType as string | undefined) || node.kind
    const nodeType = mapNodeType(rawType as string)
    if (!SUPPORTED_NODE_TYPES.includes(nodeType)) {
      throw new WorkflowNodeNotSupportedError(nodeType)
    }
  }

  // 计算拓扑排序
  const sortedNodes = topoSortFlat(nodes, edges)

  let runId = input.workflowRunId || (input.inputContext?.workflowRunId as string) || `run-${randomUUID()}`
  if (!runId.startsWith('run-')) {
    runId = `run-${runId}`
  }

  // 3. 创建 WorkflowRun 记录
  // 使用 workflow.id（DB 实际 ID，可能为 scoped）而非 input.workflowId（可能为非 scoped）
  // 修复外键约束 WorkflowRun_workflowId_fkey 违反的问题
  // R-02: 同步写入显式 projectId（从 inputContext.projectId 提取，消除弱关联）
  const projectIdFromContext =
    (input.inputContext?.projectId as string | undefined) ?? null
  const run = await prisma.workflowRun.create({
    data: {
      runId,
      workspaceId: input.workspaceId,
      workflowId: workflow.id,
      status: 'running',
      mode: input.mode || 'sequential',
      triggeredBy: input.triggeredBy || 'system',
      triggerType: input.triggerType || 'manual',
      inputContext: (input.inputContext || {}) as Prisma.InputJsonValue,
      agentId: input.agentId || null,
      sessionId: input.sessionId || null,
      // R-02: 显式 projectId 外键（可空：非项目触发的 run 不关联项目）
      projectId: projectIdFromContext,
      // 旧字段兼容
      trigger: input.triggerType || 'manual',
      input: JSON.stringify(input.inputContext || {}),
    }
  })

  // 4. 创建 StepRun 记录
  // 建立 parent/child 关系表
  const stepIdMap = new Map<string, string>() // nodeId -> stepId
  for (const node of sortedNodes) {
    stepIdMap.set(node.id, `step-${runId}-${node.id}`)
  }

  for (const node of sortedNodes) {
    const stepId = stepIdMap.get(node.id)!
    const rawType = (node.config?.nodeType as string | undefined) || node.kind
    const nodeType = mapNodeType(rawType as string)

    // 寻找 parent 和 child
    const parentEdges = edges.filter(e => e.to === node.id)
    const childEdges = edges.filter(e => e.from === node.id)

    const parentStepId = parentEdges.length > 0 ? stepIdMap.get(parentEdges[0].from) : null
    const childStepIds = childEdges.map(e => stepIdMap.get(e.to)!)

    await prisma.stepRun.create({
      data: {
        stepId,
        runId,
        workspaceId: input.workspaceId,
        nodeId: node.id,
        nodeType,
        status: 'pending',
        inputData: (node.config?.inputData as Prisma.InputJsonValue | undefined) || {},
        parentStepId,
        childStepIds: JSON.stringify(childStepIds),
        agentId: (node.config?.agentId as string | undefined) || null,
        capabilityId: ((node.config?.capabilityId || node.config?.skillId || node.config?.connectorId) as string | undefined) || null,
      }
    })
  }

  // 5. 更新 WorkflowRun.status = 'running'
  const updatedRun = await prisma.workflowRun.update({
    where: { runId },
    data: {
      status: 'running',
      startedAt: new Date(),
      lastHeartbeatAt: new Date() // T-C2: 心跳起点
    }
  })

  // 6. 写入 AuditLog
  await activeWriteAuditLog({
    actor: input.triggeredBy || 'system',
    action: 'workflow.run.started',
    targetType: 'workflow',
    targetId: workflow.id,
    detail: `Workflow run ${runId} started`,
    riskLevel: 'low',
    workspaceId: input.workspaceId,
    contextSnapshot: { runId, workflowId: workflow.id, triggeredBy: input.triggeredBy || 'system' },
    workflowRunId: runId
  })

  return updatedRun
}

// 辅助等待函数
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// 5. executeWorkflowRun
export async function executeWorkflowRun(
  runId: string,
  workspaceId: string,
  deps?: RuntimeEngineDeps
): Promise<WorkflowRun> {
  const { activeDeps, activeWriteAuditLog } = resolveEngineDeps(deps)

  // 1. 读取 WorkflowRun
  const run = await prisma.workflowRun.findUnique({
    where: { runId },
    include: { steps: true }
  })

  if (!run) {
    throw new WorkflowRunNotFoundError(runId)
  }

  if (['completed', 'failed', 'cancelled'].includes(run.status)) {
    throw new WorkflowRunAlreadyCompletedError(runId, run.status)
  }

  return (async () => {
    let currentInput = { ...(run.inputContext as Record<string, unknown>) }

    // 开始执行
    try {
      while (true) {
        // ── T-C2: Run 级存活自检（每轮循环执行）──────────────────────
        // 1) 心跳续期（updateMany 带 status 过滤，已判死的 run 写不进去）
        await touchRunHeartbeat(runId)

        // 2) 空中击落竞态防护：run 已被 cron 判死 / 人工取消 → 执行体自我终止，
        //    不再继续推进任何步骤（running / waiting 均为合法存活态）
        const liveRun = await prisma.workflowRun.findUnique({
          where: { runId },
          select: { status: true, startedAt: true }
        })
        if (!liveRun || !['running', 'waiting'].includes(liveRun.status)) {
          throw new WorkflowRunKilledError(runId, liveRun?.status ?? 'missing')
        }

        // 3) Run 级时长上限：执行体内部主动超时，不再完全依赖 cron 外部清扫
        const elapsedMs = Date.now() - (liveRun.startedAt?.getTime() ?? Date.now())
        if (elapsedMs > MAX_WORKFLOW_RUN_DURATION_MS) {
          throw new WorkflowRunTimeoutError(runId)
        }

        // 动态加载最新的 steps 状态
        const steps = await prisma.stepRun.findMany({
          where: { runId }
        })

        // 检查是否有失败的步骤且没有重试机会，若有则直接标记整体运行失败
        const failedStep = steps.find(s => s.status === 'failed')
        if (failedStep) {
          throw new Error(`Step ${failedStep.nodeId} failed: ${failedStep.errorMessage}`)
        }

        // 判断是否全部完成
        const allFinished = steps.every(s => ['completed', 'skipped'].includes(s.status))
        if (allFinished) {
          break
        }

        // 找出所有前置步骤都已完成（且自身为 pending 状态）的步骤
        const executableSteps = steps.filter(s => {
          if (s.status !== 'pending') return false
          if (!s.parentStepId) return true
          const parent = steps.find(p => p.stepId === s.parentStepId)
          return parent && ['completed', 'skipped'].includes(parent.status)
        })

        if (executableSteps.length === 0) {
          // 如果有正在运行的步骤，等待一下继续轮询
          const runningSteps = steps.filter(s => s.status === 'running')
          if (runningSteps.length > 0) {
            await sleep(500)
            continue
          }
          // 检查是否有处于 waiting-human 状态的步骤，说明暂停了
          const waitingStep = steps.find(s => s.status === 'waiting')
          if (waitingStep) {
            // 更新 WorkflowRun 为 waiting-human 并暂停
            await prisma.workflowRun.update({
              where: { runId },
              data: { status: 'waiting' }
            })
            return (await prisma.workflowRun.findUnique({ where: { runId } }))!
          }
          // 否则就是死锁或无路可走，直接退出
          break
        }

        // 执行模式分支
        if (run.mode === 'sequential') {
          // 串行执行
          const step = executableSteps[0]
          // 合并前置节点的输出
          if (step.parentStepId) {
            const parent = steps.find(p => p.stepId === step.parentStepId)
            if (parent && parent.outputData) {
              currentInput = { ...currentInput, ...(parent.outputData as Record<string, unknown>) }
            }
          }
          try {
            const output = await executeStep(step.stepId, currentInput, activeDeps)
            // 更新本节点的数据
            currentInput = { ...currentInput, ...output }
          } catch (err) {
            // 步骤执行抛错
            await failWorkflowRunAndAudit(
              runId,
              run.workflowId,
              workspaceId,
              err instanceof Error ? err.message : 'Step failed',
              err instanceof Error ? err.name || 'Error' : 'UNKNOWN_ERROR',
              step.nodeId,
              activeWriteAuditLog
            )
            throw err
          }
        } else if (run.mode === 'parallel' || run.mode === 'conditional' || run.mode === 'human-in-loop') {
          // 并行模式
          if (executableSteps.length > MAX_PARALLEL_STEPS) {
            throw new ParallelLimitExceededError(executableSteps.length, MAX_PARALLEL_STEPS)
          }

          // 同层并行执行
          const results = await Promise.allSettled(
            executableSteps.map(async (step) => {
              // 寻找前置节点数据
              let stepInput = { ...currentInput }
              if (step.parentStepId) {
                const parent = steps.find(p => p.stepId === step.parentStepId)
                if (parent && parent.outputData) {
                  stepInput = { ...stepInput, ...(parent.outputData as Record<string, unknown>) }
                }
              }
              return {
                stepId: step.stepId,
                output: await executeStep(step.stepId, stepInput, activeDeps)
              }
            })
          )

          // 收集执行结果。若有步骤失败，抛出错误中止循环
          let hasFailure = false
          const failMessages: string[] = []
          for (const res of results) {
            if (res.status === 'rejected') {
              hasFailure = true
              failMessages.push(res.reason?.message || 'Parallel step execution failed')
            } else {
              currentInput = { ...currentInput, ...res.value.output }
            }
          }

          if (hasFailure) {
            const failMessage = failMessages.join('; ')
            await failWorkflowRunAndAudit(
              runId,
              run.workflowId,
              workspaceId,
              failMessage,
              'PARALLEL_ERROR',
              undefined,
              activeWriteAuditLog
            )
            throw new Error(failMessage)
          }
        }
      }

      // 聚合所有步骤输出
      const finalSteps = await prisma.stepRun.findMany({ where: { runId } })
      const stepOutputs: Record<string, unknown> = {}
      for (const s of finalSteps) {
        if (s.status === 'completed' && s.outputData) {
          stepOutputs[s.nodeId] = s.outputData
        }
      }

      const durationMs = Date.now() - (run.startedAt ? run.startedAt.getTime() : Date.now())

      // 更新 WorkflowRun 为 completed
      // T-C2: 条件化回写 —— 若执行期间 run 已被 cron 判死 / 人工取消（status 漂移），
      // 此处不再覆盖终态，避免"已判死的 run 被执行体复活"
      const completeResult = await prisma.workflowRun.updateMany({
        where: { runId, status: 'running' },
        data: {
          status: 'completed',
          outputContext: stepOutputs as Prisma.InputJsonValue,
          completedAt: new Date(),
          durationMs,
          // 旧字段兼容
          output: JSON.stringify(stepOutputs),
          finishedAt: new Date()
        }
      })

      if (completeResult.count === 0) {
        logger.warn('[runtime-engine] WorkflowRun 已被外部终态化，放弃回写 completed', {
          runId,
          workspaceId,
        })
        return (await prisma.workflowRun.findUnique({ where: { runId } }))!
      }

      const finalRun = (await prisma.workflowRun.findUnique({ where: { runId } }))!

      // 写入 AuditLog
      const successCount = finalSteps.filter(s => s.status === 'completed').length
      const skippedCount = finalSteps.filter(s => s.status === 'skipped').length
      await activeWriteAuditLog({
        actor: 'system',
        action: 'workflow.run.completed',
        targetType: 'workflow',
        targetId: run.workflowId,
        detail: `Workflow run ${runId} completed. Total steps: ${finalSteps.length}, Success: ${successCount}, Skipped: ${skippedCount}`,
        riskLevel: 'low',
        workspaceId,
        contextSnapshot: { runId, durationMs, stepCount: finalSteps.length },
        workflowRunId: runId
      })

      // [Hermes 闭环] 完成后自动写入 ExecutionSummary + Memory，确保结果可查
      try {
        const { storeExecutionSummary, saveExecutionSummaryToMemory, computeExecutionSummaryAggregates } = await import("../execution-summary-store")
        const taskId = (run.inputContext as Record<string, unknown> | null)?.taskId as string | undefined || (run.envelopeSnapshot as Record<string, unknown> | null)?.taskId as string | undefined || undefined
        const summaryText = finalSteps
          .filter(s => s.status === 'completed' && s.outputData)
          .map(s => `${s.nodeId}: ${JSON.stringify(s.outputData)}`)
          .join("；")

        const summaryId = `sum-${runId}-${Date.now()}`
        // M11 任务3.2：eventCount / receiptHashes 真实计算
        // 注意：此处 finalSteps 来自内存刚执行的步骤（保证为最新），
        //   receiptHashes 来自 DB ActionReceipt（保证跨进程一致）
        const aggregates = await computeExecutionSummaryAggregates(workspaceId, runId)
        await storeExecutionSummary({
          summaryId,
          taskId: taskId || runId,
          workflowRunId: runId,
          workspaceId,
          finalStatus: "completed",
          startedAt: run.startedAt || run.createdAt,
          completedAt: new Date(),
          eventCount: aggregates.eventCount,
          receiptHashes: aggregates.receiptHashes,
          version: "1.0.0",
        })

        if (summaryText) {
          await saveExecutionSummaryToMemory({
            workspaceId,
            workflowRunId: runId,
            taskId,
            agentId: run.agentId || undefined,
            summaryText: summaryText.slice(0, 1000),
            outputData: stepOutputs,
          })
        }

        // SSE 推送终态事件，使前端空间板块实时收到通知
        try {
          emitEvent(createExecutionEvent({
            taskId: taskId || `t-${runId}`,
            workflowRunId: runId,
            runtimeId: "runtime-engine",
            eventType: "run.completed",
            status: "completed",
            payload: {
              runId,
              taskId: taskId || null,
              status: "completed",
              summaryId,
              summaryText: summaryText.slice(0, 500),
            },
          }))
        } catch (sseErr) {
          console.warn("[executeWorkflowRun] SSE 终态事件推送失败:", sseErr)
        }
      } catch (e) {
        console.warn("[executeWorkflowRun] Memory/Summary auto-save failed:", e)
      }

      return finalRun
    } catch (err) {
      // 容错并标记失败
      await failWorkflowRunAndAudit(
        runId,
        run.workflowId,
        workspaceId,
        err instanceof Error ? err.message : 'Unknown execution error',
        'UNKNOWN_EXECUTION_ERROR',
        undefined,
        activeWriteAuditLog
      )
      throw err
    }
  })()
}

// 6. executeStep
export async function executeStep(
  stepId: string,
  inputData: Record<string, unknown>,
  deps?: RuntimeEngineDeps
): Promise<Record<string, unknown>> {
  const { activeDeps, activeWriteAuditLog } = resolveEngineDeps(deps)

  // 1. 获取 StepRun
  const step = await prisma.stepRun.findUnique({
    where: { stepId }
  })
  if (!step) {
    throw new StepRunNotFoundError(stepId)
  }

  // 1.5 幂等保护：若已完成直接短路返回其 outputData，避免重复执行
  if (step.status === 'completed') {
    return (step.outputData as Record<string, unknown>) || {}
  }

  // 2. 状态更新为 running
  await prisma.stepRun.update({
    where: { stepId },
    data: {
      status: 'running',
      startedAt: new Date(),
      lastHeartbeatAt: new Date(), // T-C2: 步骤心跳起点
      inputData: inputData as Prisma.InputJsonValue
    }
  })

  const startTime = Date.now()

  return (async () => {
    let output: Record<string, unknown> = {}
    let retries = 0

    // T-C2: 长步骤心跳定时器 —— 深度执行（如 research 300s）期间主循环不会迭代，
    // 需在步骤执行期间独立续期 run/step 心跳，否则会被 cron 的 stale 判死误杀。
    const heartbeatTimer = setInterval(() => {
      void touchStepHeartbeat(step)
    }, WORKFLOW_HEARTBEAT_INTERVAL_MS)

    try {
    while (true) {
      try {
        if (step.nodeType === 'agent-call') {
          const nodeConfig = (step.inputData || {}) as AgentCallNodeConfig
          if (nodeConfig.subAgentIds && Array.isArray(nodeConfig.subAgentIds) && nodeConfig.subAgentIds.length > 0) {
            // 多 Agent 协同场景
            const { runOrchestration } = await import('../orchestrator')
            const session = await runOrchestration({
              workflowRunId: step.runId,
              workspaceId: step.workspaceId,
              orchestratorAgentId: (step.agentId || nodeConfig.agentId)!,
              subAgentIds: nodeConfig.subAgentIds,
              mode: nodeConfig.orchestrationMode || 'sequential',
              goal: nodeConfig.goal || step.nodeId,
              inputContext: inputData,
              createdBy: 'workflow-runtime',
            }, {
              writeAuditLog: activeDeps.writeAuditLog,
              callSubAgent: async (agentId, instruction, data, opts) => {
                if (!activeDeps.callAgent) throw new Error('callAgent not configured')
                return activeDeps.callAgent(agentId, { instruction, ...data }, opts)
              },
            })
            output = (session.mergedOutput as Record<string, unknown>) || {}
          } else {
            if (!activeDeps.callAgent) throw new Error('callAgent not configured')
            output = await activeDeps.callAgent(step.agentId!, inputData, {
              workspaceId: step.workspaceId
            })
          }
        } else if (step.nodeType === 'skill-call' || step.nodeType === 'connector-call') {
          if (!activeDeps.callCapability) throw new Error('callCapability not configured')
          // 从 Workflow 记录获取 industryId，修复 callCapability 中 MissingIndustryIdError
          let industryId: string | undefined = undefined
          try {
            const parentRun = await prisma.workflowRun.findUnique({
              where: { runId: step.runId },
              select: { workflowId: true }
            })
            if (parentRun) {
              const parentWorkflow = await prisma.workflow.findUnique({
                where: { id: parentRun.workflowId },
                select: { industryId: true }
              })
              industryId = parentWorkflow?.industryId ?? undefined
            }
          } catch { /* 查找失败不阻断执行 */ }
          output = await activeDeps.callCapability(step.capabilityId!, inputData, {
            workspaceId: step.workspaceId,
            industryId,
          })
        } else if (step.nodeType === 'condition') {
          if (!activeDeps.evaluateCondition) {
            // 内置条件匹配
            const config = (inputData.conditionConfig || {}) as ConditionNodeConfig
            const varName = config.variable
            const expected = config.expected
            const actual = varName ? inputData[varName] : undefined
            const matched = String(actual) === String(expected)
            output = { result: matched }
          } else {
            const config = (inputData.conditionConfig || {}) as ConditionNodeConfig
            const matched = activeDeps.evaluateCondition(config.expression || '', inputData)
            output = { result: matched }
          }

          // 条件处理：非匹配分支需要标记为 skipped
          const matched = !!output.result
          const childIds = JSON.parse(step.childStepIds) as string[]
          if (childIds.length > 0) {
            // 条件节点后面如果有 true 分支和 false 分支
            // 假设我们约定 childStepIds[0] 是 true 分支，childStepIds[1] 是 false 分支
            // 或者通过递归 propagateSkip 将所有未激活的分支置为 skipped
            const skippedStepId = matched ? childIds[1] : childIds[0]
            if (skippedStepId) {
              await propagateSkip(skippedStepId, step.runId)
            }
          }
        } else if (step.nodeType === 'human-approval') {
          // 人工介入
          if (!activeDeps.requestHumanApproval) {
            // 默认暂停并等待
            await prisma.stepRun.update({
              where: { stepId },
              data: { status: 'waiting' }
            })
            // 抛出暂停信号让 executeWorkflowRun 知晓
            throw new Error('Approval pending')
          } else {
            const approved = await activeDeps.requestHumanApproval(stepId, inputData)
            output = { approved }
            if (!approved) {
              // 拒绝则直接终止
              throw new Error('Human approval rejected')
            }
          }
        } else if (step.nodeType === 'merge') {
          // 合并输入
          const results = (inputData.results || []) as unknown[]
          const merged: Record<string, unknown> = {}
          for (const res of results) {
            if (res && typeof res === 'object') {
              Object.assign(merged, res)
            }
          }
          output = merged
        } else if (step.nodeType === 'branch') {
          // 透传
          output = { ...inputData }
        } else if (step.nodeType === 'delay') {
          // 延迟节点
          let delayMs = (inputData.delayMs as number) || 1000
          if (delayMs > 30000) {
            delayMs = 30000
            await activeWriteAuditLog({
              actor: 'system',
              action: 'workflow.step.warning',
              targetType: 'workflow',
              targetId: step.nodeId,
              detail: `Delay time truncated to 30s for step ${step.nodeId}`,
              riskLevel: 'low',
              workspaceId: step.workspaceId,
              workflowRunId: step.runId
            })
          }
          await sleep(delayMs)
          output = { delayedMs: delayMs }
        } else if (step.nodeType === 'noop') {
          output = { ...inputData }
        }

        // 执行成功，更新 StepRun
        const durationMs = Date.now() - startTime
        await prisma.stepRun.update({
          where: { stepId },
          data: {
            status: 'completed',
            outputData: output as Prisma.InputJsonValue,
            completedAt: new Date(),
            durationMs
          }
        })

        return output
      } catch (err) {
        if (err instanceof Error && err.message === 'Approval pending') {
          throw err
        }

        const isFastFail = err instanceof Error && (
          err.message === 'Human approval rejected' ||
          err instanceof ToolGrantMissingException ||
          err instanceof GuardrailError ||
          err instanceof GuardrailViolationError ||
          err instanceof BudgetExhaustedError ||
          err.name.includes('Grant') ||
          err.name.includes('Policy')
        )

        // 重试逻辑
        if (!isFastFail && retries < MAX_STEP_RETRIES) {
          retries++
          await prisma.stepRun.update({
            where: { stepId },
            data: { retryCount: retries }
          })
          await sleep(STEP_RETRY_DELAY_MS)
        } else {
          // 重试耗尽或命中短路，失败
          const durationMs = Date.now() - startTime
          const errorMessage = err instanceof Error ? err.message : 'Execution error'
          const errorCode = isFastFail ? 'STEP_EXECUTION_REJECTED' : 'STEP_EXECUTION_ERROR'

          await prisma.stepRun.update({
            where: { stepId },
            data: {
              status: 'failed',
              errorCode,
              errorMessage,
              completedAt: new Date(),
              durationMs
            }
          })

          try {
            await activeWriteAuditLog({
              actor: 'system',
              action: 'workflow.step.error',
              targetType: 'workflow',
              targetId: step.nodeId,
              detail: `Step ${step.nodeId} failed: ${errorMessage}`,
              riskLevel: 'high',
              workspaceId: step.workspaceId,
              contextSnapshot: { stepId, errorCode },
              workflowRunId: step.runId
            })
          } catch (auditErr) {
            console.error(`[runtime-engine] CRITICAL: failed to write AuditLog for step error`, auditErr)
          }

          throw err
        }
      }
    }
    } finally {
      clearInterval(heartbeatTimer)
    }
  })()
}

// 递归标记后续依赖节点为 skipped
async function propagateSkip(startStepId: string, runId: string): Promise<void> {
  const steps = await prisma.stepRun.findMany({ where: { runId } })
  const queue = [startStepId]
  const visited = new Set<string>()

  while (queue.length > 0) {
    const currId = queue.shift()!
    if (visited.has(currId)) continue
    visited.add(currId)

    const step = steps.find(s => s.stepId === currId)
    if (step && step.status === 'pending') {
      await prisma.stepRun.update({
        where: { stepId: currId },
        data: { status: 'skipped' }
      })
      // 把它的所有子节点也推入 queue
      const childIds = JSON.parse(step.childStepIds) as string[]
      queue.push(...childIds)
    }
  }
}

// 7. resumeWorkflowRun
export async function resumeWorkflowRun(
  runId: string,
  workspaceId: string,
  approved: boolean,
  resumedBy: string,
  deps?: RuntimeEngineDeps
): Promise<WorkflowRun | null> {
  const { activeDeps, activeWriteAuditLog } = resolveEngineDeps(deps)

  const run = await prisma.workflowRun.findUnique({
    where: { runId }
  })
  if (!run) {
    throw new WorkflowRunNotFoundError(runId)
  }

  // 寻找处于 waiting 状态的 step
  const waitingStep = await prisma.stepRun.findFirst({
    where: { runId, status: 'waiting' }
  })

  if (!waitingStep) {
    if (!approved) {
      // 容错机制：如果没有找到 waiting 状态的步骤且是被拒绝，直接取消整个工作流即可
      await cancelWorkflowRun(runId, workspaceId, resumedBy, activeDeps)
      await activeWriteAuditLog({
        actor: resumedBy,
        action: 'workflow.run.rejected',
        targetType: 'workflow',
        targetId: run.workflowId,
        detail: `Workflow run ${runId} rejected by human approval (no waiting step)`,
        riskLevel: 'medium',
        workspaceId,
        workflowRunId: runId
      })
      return await prisma.workflowRun.findUnique({ where: { runId } })
    }
    throw new Error(`No waiting step found for workflow run: ${runId}`)
  }

  if (approved) {
    // 审批通过，更新该 step 状态为 completed 并设 output
    await prisma.stepRun.update({
      where: { stepId: waitingStep.stepId },
      data: {
        status: 'completed',
        outputData: { approved: true },
        completedAt: new Date()
      }
    })
    // 将 WorkflowRun 改回 running
    await prisma.workflowRun.update({
      where: { runId },
      data: { status: 'running' }
    })
    await activeWriteAuditLog({
      actor: resumedBy,
      action: 'workflow.run.resumed',
      targetType: 'workflow',
      targetId: run.workflowId,
      detail: `Workflow run ${runId} resumed with approval`,
      riskLevel: 'low',
      workspaceId,
      workflowRunId: runId
    })
    // 异步触发继续执行（错误必须显式记录，禁止静默吞掉 — AGENTS.md §3.5 v3.11）
    executeWorkflowRun(runId, workspaceId, activeDeps).catch(async (err) => {
      const errorMessage = err instanceof Error ? err.message : String(err)
      logger.error('[runtime-engine] 审批恢复后 WorkflowRun 执行失败', {
        runId,
        workspaceId,
        error: errorMessage,
      })
      // 审批恢复失败必须同时写入 approval.resume.failed 审计（AGENTS.md §3.5 审计链强关联）
      // Promise.resolve 包装：防御 deps.writeAuditLog 返回非 Promise 的实现
      await Promise.resolve(activeWriteAuditLog({
        actor: resumedBy,
        action: 'approval.resume.failed',
        targetType: 'approval',
        targetId: runId,
        detail: `审批恢复后执行失败: ${errorMessage}`,
        riskLevel: 'high',
        workspaceId,
        workflowRunId: runId,
      })).catch((auditErr) => {
        logger.error('[runtime-engine] approval.resume.failed 审计写入失败', {
          runId,
          workspaceId,
          error: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      })
      await Promise.resolve(activeWriteAuditLog({
        actor: resumedBy,
        action: 'workflow.run.failed',
        targetType: 'workflow',
        targetId: run.workflowId,
        detail: `审批恢复后执行失败: ${errorMessage}`,
        riskLevel: 'high',
        workspaceId,
        workflowRunId: runId,
      })).catch((auditErr) => {
        logger.error('[runtime-engine] workflow.run.failed 审计写入失败', {
          runId,
          workspaceId,
          error: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      })
    })
  } else {
    // 审批拒绝，取消工作流
    await prisma.stepRun.update({
      where: { stepId: waitingStep.stepId },
      data: {
        status: 'failed',
        errorCode: 'APPROVAL_REJECTED',
        errorMessage: 'Human approval rejected',
        completedAt: new Date()
      }
    })
    await cancelWorkflowRun(runId, workspaceId, resumedBy, activeDeps)
    await activeWriteAuditLog({
      actor: resumedBy,
      action: 'workflow.run.rejected',
      targetType: 'workflow',
      targetId: run.workflowId,
      detail: `Workflow run ${runId} rejected by human approval`,
      riskLevel: 'medium',
      workspaceId,
      workflowRunId: runId
    })
  }

  return await prisma.workflowRun.findUnique({ where: { runId } })
}

// 8. cancelWorkflowRun
export async function cancelWorkflowRun(
  runId: string,
  workspaceId: string,
  cancelledBy: string,
  deps?: RuntimeEngineDeps
): Promise<WorkflowRun> {
  const activeDeps = deps || defaultDeps
  const activeWriteAuditLog = activeDeps.writeAuditLog || writeAuditLog

  const run = await prisma.workflowRun.findUnique({
    where: { runId }
  })
  if (!run) {
    throw new WorkflowRunNotFoundError(runId)
  }

  // 把所有 pending / running / waiting 的 steps 置为 skipped
  await prisma.stepRun.updateMany({
    where: {
      runId,
      status: { in: ['pending', 'running', 'waiting'] }
    },
    data: {
      status: 'skipped'
    }
  })

  const updatedRun = await prisma.workflowRun.update({
    where: { runId },
    data: {
      status: 'cancelled',
      completedAt: new Date(),
      // 旧字段兼容
      finishedAt: new Date()
    }
  })

  await activeWriteAuditLog({
    actor: cancelledBy,
    action: 'workflow.run.cancelled',
    targetType: 'workflow',
    targetId: run.workflowId,
    detail: `Workflow run ${runId} cancelled`,
    riskLevel: 'low',
    workspaceId,
    workflowRunId: runId
  })

  // P2-1：发射 run.cancelled ExecutionEvent（AGENTS.md §3.2 Execution Truth Source）
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt_cancel_${runId}_${Date.now()}`,
        // WorkflowRun 模型无 taskId 字段（taskId 在 Memory/ConversationMessage 等其他实体上），
        // ExecutionEvent.taskId 可空，这里传空字符串占位。
        taskId: '',
        workflowRunId: runId,
        runtimeId: 'hermes-engine',
        eventType: 'run.cancelled',
        status: 'cancelled',
        timestamp: new Date(),
        payload: { cancelledBy, runId } as Prisma.InputJsonValue,
        version: '1.0',
        workspaceId,
      },
    })
  } catch (e) {
    // ExecutionEvent 写入失败不阻塞主流程，但必须记录 AuditLog（AGENTS.md §3.5）
    const errorMessage = e instanceof Error ? e.message : String(e)
    await activeWriteAuditLog({
      actor: cancelledBy,
      action: 'execution.event.write_failed',
      targetType: 'workflow',
      targetId: run.workflowId,
      detail: `ExecutionEvent 写入失败 (cancel): ${errorMessage}`,
      riskLevel: 'medium',
      workspaceId,
      workflowRunId: runId,
    })
  }

  return updatedRun
}

// 9. getWorkflowRunStatus
export async function getWorkflowRunStatus(
  runId: string,
  workspaceId: string
): Promise<{
  run: WorkflowRun
  steps: StepRun[]
  summary: {
    total: number
    pending: number
    running: number
    completed: number
    failed: number
    skipped: number
  }
}> {
  const run = await prisma.workflowRun.findUnique({
    where: { runId }
  })
  if (!run) {
    throw new WorkflowRunNotFoundError(runId)
  }

  const steps = await prisma.stepRun.findMany({
    where: { runId }
  })

  const total = steps.length
  const pending = steps.filter(s => s.status === 'pending').length
  const running = steps.filter(s => s.status === 'running').length
  const completed = steps.filter(s => s.status === 'completed').length
  const failed = steps.filter(s => s.status === 'failed').length
  const skipped = steps.filter(s => s.status === 'skipped').length

  return {
    run,
    steps,
    summary: {
      total,
      pending,
      running,
      completed,
      failed,
      skipped
    }
  }
}

// ─────────────────────────────────────────────────────────────────
// dispatchEnvelope — TD-004: First-class TaskEnvelope dispatch API
//
// Replaces the `inputContext: { envelope } as any` hack in
// workflow-run-starter.ts. The envelope is a typed top-level param
// and is persisted to WorkflowRun.envelopeSnapshot for audit/policy.
// ─────────────────────────────────────────────────────────────────

export interface DispatchEnvelopeInput {
  envelope: {
    taskId: string
    workspaceId: string
    agentId?: string
    actionType?: string
    riskLevel?: string
    automationLevel?: string
    input?: Record<string, unknown>
    policySnapshotVersion?: string
    [key: string]: unknown   // allow extra fields from event-contracts evolution
  }
  workflowId: string
  workspaceId: string
  triggeredBy?: string
  agentId?: string
  mode?: 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'
}

export async function dispatchEnvelope(
  input: DispatchEnvelopeInput,
  deps?: RuntimeEngineDeps,
): Promise<{ run: WorkflowRun; envelopeTaskId: string }> {
  const { envelope, ...runInput } = input

  const { activeWriteAuditLog } = resolveEngineDeps(deps)

  const rawRisk = envelope.riskLevel as string
  // 审计 riskLevel 值域不含 'critical'（AuditRiskLevel = low|medium|high），显式映射
  const auditRiskLevel = rawRisk === "critical" || rawRisk === "high"
    ? "high"
    : rawRisk === "medium"
      ? "medium"
      : "low"

  await activeWriteAuditLog({
    actor: envelope.agentId || 'system',
    action: 'workflow.run.dispatched',
    targetType: 'workflow',
    targetId: runInput.workflowId,
    detail: `Dispatching TaskEnvelope (taskId: ${envelope.taskId}) to Workflow (workflowId: ${runInput.workflowId})`,
    riskLevel: auditRiskLevel,
    workspaceId: runInput.workspaceId,
    workflowRunId: envelope.taskId,
    contextSnapshot: {
      envelope,
      mode: runInput.mode,
      triggeredBy: runInput.triggeredBy
    }
  })

  // 1. Start the workflow run — envelope.taskId is the idempotency key
  const run = await startWorkflowRun(
    {
      workflowId: runInput.workflowId,
      workspaceId: runInput.workspaceId,
      agentId: runInput.agentId ?? envelope.agentId,
      mode: runInput.mode,
      triggeredBy: runInput.triggeredBy,
      triggerType: 'agent-dispatch',
      workflowRunId: (envelope.workflowRunId as string | undefined) ?? undefined,
      // Pass clean, typed inputContext — no more `as any`
      inputContext: {
        taskId: envelope.taskId,
        workflowRunId: envelope.workflowRunId,
        actionType: envelope.actionType ?? 'unknown',
        riskLevel: envelope.riskLevel ?? 'low',
        automationLevel: envelope.automationLevel ?? 'L2',
        ...(envelope.input ?? {}),
      },
    },
    deps,
  )

  // 2. Persist the full envelope snapshot on the run record for audit/policy
  await prisma.workflowRun.update({
    where: { runId: run.runId },
    data: {
      envelopeSnapshot: envelope as Prisma.InputJsonValue,  // Json field — safe cast, no business logic
    },
  })

  return { run, envelopeTaskId: envelope.taskId }
}
