import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { randomUUID } from "crypto"
import type { WriteAuditLogInput } from "@/lib/server/audit"
import { logger } from "@/lib/logger"
import type { Prisma, SubAgentTask, OrchestrationSession } from "@/generated/prisma-v3/client"
import type { RuntimeLeaseRequest } from "@orrix/agent-os/event-contracts"

// ─── P0-8 修复：ExecutionEvent 写入辅助 ──────────────────────────────────
// AGENTS.md §3.2 Execution Truth Source：每个 AuditLog 位置同步写入
// ExecutionEvent 作为执行证据。写入失败不阻塞主流程。
async function writeOrchestratorExecutionEvent(input: {
  taskId: string
  workflowRunId: string
  workspaceId: string
  eventType: string
  status: "started" | "progress" | "completed" | "failed" | "cancelled"
  detail: string
  sessionId?: string
  payloadContext?: Record<string, unknown>
}): Promise<void> {
  try {
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        runtimeId: "orchestrator",
        eventType: input.eventType,
        status: input.status,
        timestamp: new Date(),
        payload: {
          detail: input.detail,
          sessionId: input.sessionId ?? null,
          ...input.payloadContext,
        },
        workspaceId: input.workspaceId,
      },
    })
  } catch {
    // 事件写入失败不阻塞主流程（审计非致命原则）
  }
}

// ─── 顶层常量（不可作为运行时参数覆盖）────────────────────────────────────
export { ORCHESTRATOR_CONTRACT_VERSION as ORCHESTRATOR_VERSION } from "@/lib/server/contract-versions"

/** 单次编排 Session 默认超时（15 分钟） */
export const DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000

/** 单 Session 最多 Sub-Agent 数量 */
export const MAX_SUB_AGENTS = 8

/** 子任务默认超时（5 分钟） */
export const SUB_AGENT_TASK_TIMEOUT_MS = 5 * 60 * 1000

/** 默认结果合并策略 */
export const RESULT_MERGE_STRATEGY_DEFAULT = 'union' as const

/** 子任务最大重试次数（不含首次） */
export const MAX_TASK_RETRIES = 2

/** 子任务重试等待间隔（ms） */
export const TASK_RETRY_DELAY_MS = 2000

// ─── 错误类型（共 6 个）────────────────────────────────────────────────
export class OrchestrationSessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Orchestration session not found: ${sessionId}`)
    this.name = 'OrchestrationSessionNotFoundError'
  }
}

export class OrchestrationSessionAlreadyActiveError extends Error {
  constructor(sessionId: string) {
    super(`Orchestration session is already active: ${sessionId}`)
    this.name = 'OrchestrationSessionAlreadyActiveError'
  }
}

export class SubAgentNotAvailableError extends Error {
  constructor(agentId: string) {
    super(`Sub-agent not available or not found: ${agentId}`)
    this.name = 'SubAgentNotAvailableError'
  }
}

export class SubAgentLimitExceededError extends Error {
  constructor(limit: number) {
    super(`Session sub-agent count exceeds limit of ${limit}`)
    this.name = 'SubAgentLimitExceededError'
  }
}

export class SessionTimeoutError extends Error {
  constructor(sessionId: string, timeoutMs: number) {
    super(`Orchestration session timed out after ${timeoutMs}ms: ${sessionId}`)
    this.name = 'SessionTimeoutError'
  }
}

export class TaskDispatchError extends Error {
  constructor(agentId: string, reason: string) {
    super(`Failed to dispatch task to agent ${agentId}: ${reason}`)
    this.name = 'TaskDispatchError'
  }
}

// ─── 依赖接口 ─────────────────────────────────────────────────────────
export interface OrchestratorDeps {
  writeAuditLog: (input: WriteAuditLogInput) => Promise<void>
  callSubAgent: (
    agentId: string,
    instruction: string,
    inputData: Record<string, unknown>,
    opts: { workspaceId: string; timeoutMs: number }
  ) => Promise<Record<string, unknown>>
  mergeResults?: (
    results: Array<{ agentId: string; output: Record<string, unknown> }>,
    strategy: string
  ) => Record<string, unknown>
}

// ─── 本地 CUID 实现 ────────────────────────────────────────────────────
function cuid(): string {
  return randomUUID().replace(/-/g, '')
}

// ─── 私有辅助函数：mergeSubAgentResults ─────────────────────────────────
function mergeSubAgentResults(
  results: Array<{ agentId: string; output: Record<string, unknown> }>,
  strategy: string
): Record<string, unknown> {
  if (results.length === 0) return {}

  if (strategy === 'append') {
    const appended: Record<string, unknown> = {}
    for (const res of results) {
      appended[res.agentId] = res.output
    }
    return appended
  }

  if (strategy === 'first-wins') {
    return results[0].output
  }

  if (strategy === 'majority') {
    const majority: Record<string, unknown> = {}
    const keys = new Set<string>()
    for (const res of results) {
      Object.keys(res.output).forEach(k => keys.add(k))
    }

    for (const key of keys) {
      const valuesCount = new Map<string | number, number>()
      for (const res of results) {
        const val = res.output[key]
        if (typeof val === 'string' || typeof val === 'number') {
          valuesCount.set(val, (valuesCount.get(val) || 0) + 1)
        }
      }

      let maxCount = 0
      let majorityValue: string | number | undefined = undefined
      for (const [val, count] of valuesCount.entries()) {
        if (count > maxCount) {
          maxCount = count
          majorityValue = val
        } else if (count === maxCount && majorityValue !== undefined) {
          if (typeof val === typeof majorityValue) {
            if (val < majorityValue) {
              majorityValue = val
            }
          }
        }
      }

      if (majorityValue !== undefined) {
        majority[key] = majorityValue
      } else {
        majority[key] = results[0].output[key]
      }
    }
    return majority
  }

  // union (default)
  return results.reduce((acc, { output }) => ({ ...acc, ...output }), {})
}

// ─── 核心函数：createOrchestrationSession ──────────────────────────────

/**
 * OrchestrationSession 的可序列化快照。
 * 新表（HermesCognitiveSession）为真相源，旧表（OrchestrationSession）由双写适配器旁路。
 * 字段均声明为可选：不同写入路径（新表 / Runtime Pool / 旧表）产出的会话字段集不同。
 */
export interface OrchestrationSessionSnapshot {
  /** 会话 ID（新表 cognitiveSessionId → 旧表 sessionId 兼容映射） */
  sessionId?: string
  workspaceId?: string
  status?: string
  /** 子智能体 ID 列表（JSON 字符串形态） */
  subAgentIds?: unknown
  inputContext?: unknown
  workflowRunId?: string | null
  /** 可空：HermesCognitiveSession 主表该列可空（String?），双写/回退路径直接展开整行 */
  orchestratorAgentId?: string | null
  goal?: string | null
  /** 结果合并产物（JSON 对象） */
  mergedOutput?: unknown
  /** Runtime Pool 租约 ID（SESSION_ADAPTER_USE_RUNTIME_POOL=true 时存在） */
  leaseId?: string
}

export async function createOrchestrationSession(
  input: {
    workflowRunId: string
    workspaceId: string
    orchestratorAgentId: string
    subAgentIds: string[]
    mode: 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'
    goal: string
    inputContext?: Record<string, unknown>
    createdBy?: string
    sessionTimeoutMs?: number
    sessionId?: string
  },
  deps?: OrchestratorDeps
): Promise<OrchestrationSessionSnapshot> {
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  // 1. subAgentIds.length <= MAX_SUB_AGENTS
  if (input.subAgentIds.length > MAX_SUB_AGENTS) {
    throw new SubAgentLimitExceededError(MAX_SUB_AGENTS)
  }

  // 2. 从 DB 查询所有 subAgentIds 是否存在且 status='active'
  for (const agentId of input.subAgentIds) {
    const agent = await prisma.agent.findUnique({
      where: { id: agentId }
    })
    if (!agent || agent.status !== 'active') {
      throw new SubAgentNotAvailableError(agentId)
    }
  }

  // 3. 从 DB 查询 orchestratorAgentId 是否存在且其 automationLevel 为 'L3' 或 'L4'
  const orchestrator = await prisma.agent.findUnique({
    where: { id: input.orchestratorAgentId }
  })
  if (!orchestrator) {
    throw new SubAgentNotAvailableError(input.orchestratorAgentId)
  }
  if (orchestrator.automationLevel !== 'L3' && orchestrator.automationLevel !== 'L4') {
    throw new Error('Orchestrator agent must be L3+ automation level')
  }

  // 4. 创建 Session 记录（新表优先 → 旧表旁路）
  //
  // 修复说明（子任务1）：原实现先直接 prisma.orchestrationSession.create（旧表优先），
  // 再调用 writeCognitiveSessionDual（双写），导致旧表被写入两次且顺序违反契约。
  // 现统一为：通过 writeCognitiveSessionDual 作为唯一写入路径，新表 HermesCognitiveSession
  // 为真相源，旧表 OrchestrationSession 由双写适配器内部旁路处理。
  //
  // Feature flag SESSION_ADAPTER_USE_RUNTIME_POOL（默认 false）：
  // - false：走 writeCognitiveSessionDual（双写模式，新表优先，旧表旁路）
  // - true：走 openHermesSession（Runtime Pool + MCP stdio，符合 §3.6 完整契约）
  //   观察期 7 天后根据双写失败计数器决定是否切换为 true。
  const sessionId = input.sessionId || `sess_${cuid()}`
  const useRuntimePool = process.env.SESSION_ADAPTER_USE_RUNTIME_POOL === 'true'
  let session: OrchestrationSessionSnapshot

  if (useRuntimePool) {
    // 路径B：走 Runtime Pool + MCP stdio（符合 §3.6 完整契约）
    // 注意：openHermesSession 内部会调用 writeCognitiveSessionDual 完成双写
    try {
      const { openHermesSession } = await import("@/lib/server/adapters/hermes/session-adapter")
      const { createRuntimePoolManager } = await import("@/lib/server/runtime-pool/factory")
      const { ProcessProvisioner } = await import("@orrix/agent-os/runtime-pool")

      const pool = createRuntimePoolManager()
      const provisioner = new ProcessProvisioner()
      const handle = await openHermesSession(
        {
          taskId: `task-${randomUUID()}`,
          workflowRunId: input.workflowRunId,
          workspaceId: input.workspaceId,
          industryId: '', // orchestrator 层暂无 industryId，由下游 skill-executor 注入
          agentId: input.orchestratorAgentId,
          actionType: 'orchestration.session.create',
          input: input.inputContext ?? {},
          automationLevel: 'L3',
          riskLevel: 'low',
          idempotencyKey: `idem-${randomUUID()}`,
          callbackTarget: 'local-orchestrator',
          policySnapshotVersion: '1.0',
          version: '1.0.0',
        },
        {
          createLease: (req: RuntimeLeaseRequest) => pool.createLease(req),
          reclaimLease: (leaseId: string) => pool.reclaimLease(leaseId),
          getChildProcess: (runtimeId: string) => provisioner.getChildProcess(runtimeId),
        }
      )
      session = {
        sessionId: handle.sessionId,
        workspaceId: handle.workspaceId,
        status: 'initializing',
        leaseId: handle.lease.leaseId,
      }
    } catch (err) {
      logger.error("[orchestrator] openHermesSession 失败，回退到双写模式", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      // 回退到双写模式（Feature flag 观察期内的容错策略）
      const { writeCognitiveSessionDual } = await import("@/lib/server/session-migration-adapter")
      const result = await writeCognitiveSessionDual({
        cognitiveSessionId: sessionId,
        workspaceId: input.workspaceId,
        orchestratorAgentId: input.orchestratorAgentId,
        subAgentIds: input.subAgentIds,
        mode: input.mode,
        goal: input.goal,
        inputContext: input.inputContext,
        status: 'initializing',
        createdBy: input.createdBy,
      })
      session = result.cognitiveSession
    }
  } else {
    // 路径A：双写模式（新表优先 → 旧表旁路，过渡期默认路径）
    try {
      const { writeCognitiveSessionDual } = await import("@/lib/server/session-migration-adapter")
      const result = await writeCognitiveSessionDual({
        cognitiveSessionId: sessionId,
        workspaceId: input.workspaceId,
        orchestratorAgentId: input.orchestratorAgentId,
        subAgentIds: input.subAgentIds,
        mode: input.mode,
        goal: input.goal,
        inputContext: input.inputContext,
        status: 'initializing',
        createdBy: input.createdBy,
      })
      // 字段映射：HermesCognitiveSession.cognitiveSessionId → 返回值的 sessionId
      // 保持与旧 OrchestrationSession 返回结构兼容，避免下游消费者断裂
      const cognitive = result.cognitiveSession
      session = {
        ...cognitive,
        sessionId: cognitive.cognitiveSessionId ?? sessionId,
      }
    } catch (err) {
      logger.error("[orchestrator] writeCognitiveSessionDual 失败，新表优先已抛异常阻塞", {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      throw err // 新表是真相源，写入失败必须阻塞
    }
  }

  // 4b. [M4 双写] 同步写入 WorkflowSession（新表优先）
  if (input.workflowRunId) {
    try {
      const { writeWorkflowSessionDual } = await import("@/lib/server/session-migration-adapter")
      await writeWorkflowSessionDual({
        workflowSessionId: `wfsess_${input.workflowRunId}`,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        cognitiveSessionId: sessionId,
        status: 'pending',
      })
    } catch (err) {
      logger.error("[M4] WorkflowSession 双写失败，新表优先已抛异常阻塞", {
        workflowRunId: input.workflowRunId,
        error: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
  }

  // 5. 若 workflowRunId 传入，更新 WorkflowRun.sessionId = session.sessionId
  if (input.workflowRunId) {
    try {
      await prisma.workflowRun.update({
        where: { runId: input.workflowRunId },
        data: { sessionId }
      })
    } catch {
      // ignore
    }
  }

  // 6. writeAuditLog
  await activeWriteAuditLog({
    actor: input.createdBy || 'system',
    action: 'orchestration.session.created',
    targetType: 'orchestration',
    targetId: sessionId,
    detail: `Orchestration session ${sessionId} created with mode ${input.mode}`,
    riskLevel: 'low',
    workspaceId: input.workspaceId
  })

  // P0-8 修复：同步写入 ExecutionEvent 作为执行证据
  await writeOrchestratorExecutionEvent({
    taskId: `session-${sessionId}`,
    workflowRunId: input.workflowRunId,
    workspaceId: input.workspaceId,
    eventType: 'session.created',
    status: 'started',
    detail: `Orchestration session ${sessionId} created with mode ${input.mode}`,
    sessionId,
    payloadContext: {
      mode: input.mode,
      orchestratorAgentId: input.orchestratorAgentId,
      subAgentCount: input.subAgentIds.length,
      createdBy: input.createdBy ?? null,
    },
  })

  return session
}

// ─── 核心函数：dispatchSubAgentTask ───────────────────────────────────
export async function dispatchSubAgentTask(
  sessionId: string,
  agentId: string,
  instruction: string,
  inputData: Record<string, unknown>,
  workspaceId: string,
  opts?: {
    timeoutMs?: number
    maxRetries?: number
    priority?: 'low' | 'normal' | 'high' | 'urgent'
  },
  deps?: OrchestratorDeps
): Promise<SubAgentTask> {
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const timeoutMs = opts?.timeoutMs || SUB_AGENT_TASK_TIMEOUT_MS
  const maxRetries = opts?.maxRetries !== undefined ? opts.maxRetries : MAX_TASK_RETRIES
  const priority = opts?.priority || 'normal'

  // 1. 从 DB 读取 OrchestrationSession
  const session = await prisma.orchestrationSession.findUnique({
    where: { sessionId }
  })
  if (!session) {
    throw new OrchestrationSessionNotFoundError(sessionId)
  }
  if (session.status !== 'running' && session.status !== 'initializing') {
    throw new Error(`Cannot dispatch task to session in status: ${session.status}`)
  }

  // 2. 校验 agentId 在 session.subAgentIds 中
  const subAgentIds = JSON.parse(session.subAgentIds) as string[]
  if (!subAgentIds.includes(agentId)) {
    throw new SubAgentNotAvailableError(agentId)
  }

  const taskId = `task_${cuid()}`

  // 3. 创建 SubAgentTask 记录
  const task = await prisma.subAgentTask.create({
    data: {
      taskId,
      sessionId,
      workspaceId,
      agentId,
      instruction,
      inputData: inputData as Prisma.InputJsonValue,
      status: 'pending',
      retryCount: 0,
      maxRetries,
      timeoutMs,
      priority
    }
  })

  // 4. 写入 AgentMessage (type='task-dispatch')
  const messageIdDispatch = `msg_${cuid()}`
  await prisma.agentMessage.create({
    data: {
      messageId: messageIdDispatch,
      sessionId,
      workspaceId,
      fromAgentId: session.orchestratorAgentId,
      toAgentId: agentId,
      fromRole: 'orchestrator',
      messageType: 'task-dispatch',
      payload: { instruction, inputData, timeoutMs, priority } as Prisma.InputJsonValue,
      taskId
    }
  })

  // 5. 更新 SubAgentTask.status = 'running', startedAt = now
  await prisma.subAgentTask.update({
    where: { taskId },
    data: {
      status: 'running',
      startedAt: new Date()
    }
  })

  const startTime = Date.now()

  // 6. 执行调用 (带重试)
  const callWithRetry = async (attempt: number): Promise<Record<string, unknown>> => {
    try {
      // T-R1 修复：超时定时器在调用 settle 后必须清理，否则每次调用泄漏一个
      // 最长 timeoutMs 的挂起 timer（保持事件循环存活、延迟停机）
      const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('TASK_TIMEOUT')), task.timeoutMs)
        deps!.callSubAgent(agentId, instruction, inputData, {
          workspaceId,
          timeoutMs: task.timeoutMs
        }).then(
          (v) => { clearTimeout(timer); resolve(v as Record<string, unknown>) },
          (e) => { clearTimeout(timer); reject(e) }
        )
      })
      return result
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : String(err)
      const isTimeout = errMessage === 'TASK_TIMEOUT'
      if (!isTimeout && attempt < task.maxRetries) {
        const retryDelay = process.env.NODE_ENV === 'test' ? 0 : TASK_RETRY_DELAY_MS
        await new Promise(r => setTimeout(r, retryDelay))
        await prisma.subAgentTask.update({
          where: { taskId },
          data: { retryCount: attempt + 1 }
        })
        return callWithRetry(attempt + 1)
      }

      // 超时 或 重试耗尽
      const errorCode = isTimeout ? 'TASK_TIMEOUT' : 'TASK_FAILED'
      await prisma.subAgentTask.update({
        where: { taskId },
        data: {
          status: 'failed',
          errorCode,
          errorMessage: errMessage,
          completedAt: new Date()
        }
      })
      
      // 写入 task-error 消息
      const messageIdError = `msg_${cuid()}`
      await prisma.agentMessage.create({
        data: {
          messageId: messageIdError,
          sessionId,
          workspaceId,
          fromAgentId: agentId,
          toAgentId: session.orchestratorAgentId,
          fromRole: 'sub-agent',
          messageType: 'task-error',
          payload: { errorCode, message: errMessage, retryable: !isTimeout } as Prisma.InputJsonValue,
          taskId
        }
      })

      if (isTimeout) {
        throw new SessionTimeoutError(taskId, task.timeoutMs)
      }
      throw new TaskDispatchError(agentId, errMessage)
    }
  }

  const output = await callWithRetry(0)

  // 7. 成功后
  const latencyMs = Date.now() - startTime
  const updatedTask = await prisma.subAgentTask.update({
    where: { taskId },
    data: {
      status: 'completed',
      output: output as Prisma.InputJsonValue,
      completedAt: new Date()
    }
  })

  // 写入 AgentMessage (type='task-result')
  const messageIdResult = `msg_${cuid()}`
  await prisma.agentMessage.create({
    data: {
      messageId: messageIdResult,
      sessionId,
      workspaceId,
      fromAgentId: agentId,
      toAgentId: session.orchestratorAgentId,
      fromRole: 'sub-agent',
      messageType: 'task-result',
      payload: { output, summary: 'completed', latencyMs } as Prisma.InputJsonValue,
      correlationId: messageIdDispatch,
      taskId
    }
  })

  // 8. writeAuditLog
  await activeWriteAuditLog({
    actor: session.orchestratorAgentId,
    action: 'orchestration.task.dispatched',
    targetType: 'orchestration',
    targetId: sessionId,
    detail: `Sub-agent task ${taskId} completed by agent ${agentId}`,
    riskLevel: 'low',
    workspaceId
  })

  // P0-8 修复：同步写入 ExecutionEvent 作为执行证据
  await writeOrchestratorExecutionEvent({
    taskId,
    workflowRunId: session.workflowRunId || `session-${sessionId}`,
    workspaceId,
    eventType: 'task.dispatched',
    status: 'completed',
    detail: `Sub-agent task ${taskId} completed by agent ${agentId}`,
    sessionId,
    payloadContext: {
      agentId,
      latencyMs,
      orchestratorAgentId: session.orchestratorAgentId,
    },
  })

  // 9. 返回 SubAgentTask (含 output)
  return updatedTask
}

// ─── 核心函数：runOrchestration ───────────────────────────────────────
export async function runOrchestration(
  input: {
    workflowRunId: string
    workspaceId: string
    orchestratorAgentId: string
    subAgentIds: string[]
    mode: 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'
    goal: string
    inputContext?: Record<string, unknown>
    subInstructions?: Record<string, string>
    sessionTimeoutMs?: number
    createdBy?: string
    sessionId?: string
  },
  deps?: OrchestratorDeps
): Promise<OrchestrationSessionSnapshot> {
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const sessionTimeoutMs = input.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS

  let session: OrchestrationSessionSnapshot | null = null
  const startTime = Date.now()

  const runInternal = async () => {
    // ① 调用 createOrchestrationSession
    session = await createOrchestrationSession(input, deps)
    const sessionId = session.sessionId!

    // ② 更新 Session.status = 'running'
    await prisma.orchestrationSession.update({
      where: { sessionId },
      data: { status: 'running', startedAt: new Date() }
    })

    const subAgentIds = JSON.parse(session.subAgentIds as string) as string[]
    const successResults: Array<{ agentId: string; output: Record<string, unknown> }> = []
    const failureResults: Array<{ agentId: string; error: string }> = []

    if (input.mode === 'sequential') {
      let pipelineInput = input.inputContext ?? {}
      for (const agentId of subAgentIds) {
        const instruction = input.subInstructions?.[agentId] ?? input.goal
        const task = await dispatchSubAgentTask(
          sessionId,
          agentId,
          instruction,
          pipelineInput,
          input.workspaceId,
          undefined,
          deps
        )
        pipelineInput = { ...pipelineInput, ...(task.output as Record<string, unknown>) }
        successResults.push({ agentId, output: task.output as Record<string, unknown> })
      }
    } else if (input.mode === 'parallel') {
      const promises = subAgentIds.map(async (agentId) => {
        const instruction = input.subInstructions?.[agentId] ?? input.goal
        const task = await dispatchSubAgentTask(
          sessionId,
          agentId,
          instruction,
          input.inputContext ?? {},
          input.workspaceId,
          undefined,
          deps
        )
        return { agentId, output: task.output as Record<string, unknown> }
      })

      const settled = await Promise.allSettled(promises)
      for (let i = 0; i < settled.length; i++) {
        const s = settled[i]
        const agentId = subAgentIds[i]
        if (s.status === 'fulfilled') {
          successResults.push(s.value)
        } else {
          logger.error(`[PARALLEL FAIL] agentId: ${agentId}`, {
            service: "orchestrator",
            action: "orchestration.subagent.failed",
            traceId: sessionId,
            workspaceId: input.workspaceId,
            errorCode: "SUBAGENT_FAILED",
            errorMessage: s.reason?.message || String(s.reason),
            errorStack: s.reason?.stack,
          })
          failureResults.push({ agentId, error: s.reason.message || 'Execution failed' })
        }
      }
    } else if (input.mode === 'conditional') {
      const condition = input.inputContext?.condition as string | undefined
      const activeAgentIds = condition
        ? subAgentIds.filter(id => (input.inputContext?.activeAgentIds as string[] | undefined)?.includes(id))
        : []
      const skippedAgentIds = subAgentIds.filter(id => !activeAgentIds.includes(id))

      // 将 skipped 的 SubAgentTask 创建并直接标记为 status='skipped'
      for (const agentId of skippedAgentIds) {
        await prisma.subAgentTask.create({
          data: {
            taskId: `task_${cuid()}`,
            sessionId,
            workspaceId: input.workspaceId,
            agentId,
            instruction: input.subInstructions?.[agentId] ?? input.goal,
            status: 'skipped',
            retryCount: 0,
            maxRetries: 0,
            timeoutMs: 0,
            priority: 'normal'
          }
        })
      }

      // 仅对 activeAgentIds 调用 dispatchSubAgentTask
      for (const agentId of activeAgentIds) {
        const instruction = input.subInstructions?.[agentId] ?? input.goal
        const task = await dispatchSubAgentTask(
          sessionId,
          agentId,
          instruction,
          input.inputContext ?? {},
          input.workspaceId,
          undefined,
          deps
        )
        successResults.push({ agentId, output: task.output as Record<string, unknown> })
      }
    } else if (input.mode === 'human-in-loop') {
      const firstAgent = subAgentIds[0]
      const instruction = input.subInstructions?.[firstAgent] ?? input.goal
      const task = await dispatchSubAgentTask(
        sessionId,
        firstAgent,
        instruction,
        input.inputContext ?? {},
        input.workspaceId,
        undefined,
        deps
      )
      successResults.push({ agentId: firstAgent, output: task.output as Record<string, unknown> })

      // 暂停，等待人工介入
      await prisma.orchestrationSession.update({
        where: { sessionId },
        data: {
          status: 'waiting-human',
          humanInterventionReason: 'human-in-loop mode: awaiting approval to continue'
        }
      })

      const res = await prisma.orchestrationSession.findUnique({
        where: { sessionId }
      })
      if (!res) throw new OrchestrationSessionNotFoundError(sessionId)
      return res
    }

    // 合并结果
    const mergeStrategy = (input.inputContext?.mergeStrategy as string | undefined) || RESULT_MERGE_STRATEGY_DEFAULT
    const mergedOutput = deps?.mergeResults
      ? deps.mergeResults(successResults, mergeStrategy)
      : mergeSubAgentResults(successResults, mergeStrategy)

    // 写回 Session
    let finalStatus: 'completed' | 'failed' = 'completed'
    if (failureResults.length > 0 && successResults.length === 0) {
      finalStatus = 'failed'
    }

    const finalSession = await prisma.orchestrationSession.update({
      where: { sessionId },
      data: {
        status: finalStatus,
        mergedOutput: mergedOutput as Prisma.InputJsonValue,
        completedAt: new Date()
      }
    })

    // AuditLog
    const durationMs = Date.now() - startTime
    if (finalStatus === 'completed') {
      await activeWriteAuditLog({
        actor: input.orchestratorAgentId,
        action: 'orchestration.session.completed',
        targetType: 'orchestration',
        targetId: sessionId,
        detail: `Orchestration session ${sessionId} completed. Tasks: ${subAgentIds.length}, Success: ${successResults.length}, Failures: ${failureResults.length}, Duration: ${durationMs}ms`,
        riskLevel: 'low',
        workspaceId: input.workspaceId
      })
      // P0-8 修复：同步写入 ExecutionEvent
      await writeOrchestratorExecutionEvent({
        taskId: `session-${sessionId}`,
        workflowRunId: input.workflowRunId,
        workspaceId: input.workspaceId,
        eventType: 'session.completed',
        status: 'completed',
        detail: `Orchestration session ${sessionId} completed. Tasks: ${subAgentIds.length}, Success: ${successResults.length}, Failures: ${failureResults.length}, Duration: ${durationMs}ms`,
        sessionId,
        payloadContext: {
          totalTasks: subAgentIds.length,
          successCount: successResults.length,
          failureCount: failureResults.length,
          durationMs,
        },
      })
    } else {
      await activeWriteAuditLog({
        actor: input.orchestratorAgentId,
        action: 'orchestration.session.failed',
        targetType: 'orchestration',
        targetId: sessionId,
        detail: `Orchestration session ${sessionId} failed. All sub-agents failed.`,
        riskLevel: 'high',
        workspaceId: input.workspaceId
      })
      // P0-8 修复：同步写入 ExecutionEvent
      await writeOrchestratorExecutionEvent({
        taskId: `session-${sessionId}`,
        workflowRunId: input.workflowRunId,
        workspaceId: input.workspaceId,
        eventType: 'session.failed',
        status: 'failed',
        detail: `Orchestration session ${sessionId} failed. All sub-agents failed.`,
        sessionId,
        payloadContext: {
          totalTasks: subAgentIds.length,
          failureCount: failureResults.length,
          failureReasons: failureResults.map(f => ({ agentId: f.agentId, error: f.error })),
        },
      })
    }

    return finalSession
  }

  // §3.5（P1 修复 2026-10-31）：会话级超时不再使用应用内 Promise.race —— 应用内超时
  // 既无法取消底层执行（runInternal 继续跑、结果被丢弃），进程死亡后还会把会话永久
  // 留在 running 态。统一委托给 /api/cron/workflow-timeout 巡检补偿器
  // （sweepTimedOutOrchestrationSessions，条件化回写防 TOCTOU），与 runtime-engine 的
  // cron 驱动超时范式对齐。单任务级超时（dispatchSubAgentTask）不在本条约束范围。
  try {
    return await runInternal()
  } catch (err) {
    if (err instanceof SessionTimeoutError) {
      // session 仅在 runInternal 闭包内被赋值，外层 catch 的 CFA 会把它推断为 never；
      // 显式断言回声明类型后读取（无运行时空操作）。
      const activeSessionId = (session as OrchestrationSessionSnapshot | null)?.sessionId || input.sessionId || 'unknown'
      await prisma.orchestrationSession.update({
        where: { sessionId: activeSessionId },
        data: {
          status: 'failed',
          failureReason: 'session timeout',
          failedAt: new Date()
        }
      })
      await activeWriteAuditLog({
        actor: input.orchestratorAgentId,
        action: 'orchestration.session.failed',
        targetType: 'orchestration',
        targetId: activeSessionId,
        detail: `Orchestration session ${activeSessionId} failed due to timeout`,
        riskLevel: 'high',
        workspaceId: input.workspaceId
      })
      // P0-8 修复：同步写入 ExecutionEvent
      await writeOrchestratorExecutionEvent({
        taskId: `session-${activeSessionId}`,
        workflowRunId: input.workflowRunId,
        workspaceId: input.workspaceId,
        eventType: 'session.timeout',
        status: 'failed',
        detail: `Orchestration session ${activeSessionId} failed due to timeout`,
        sessionId: activeSessionId,
        payloadContext: {
          timeoutMs: sessionTimeoutMs,
          failureReason: 'session timeout',
        },
      })
    }
    throw err
  }
}

// ─── Cron 巡检补偿器：回收超时 OrchestrationSession（§3.5，P1 修复 2026-10-31）───
// 会话级超时的唯一执行者（runOrchestration 已移除应用内 Promise.race）。
// 仅回收 status='running' 的会话（waiting-human 为合法的人工审批暂停态，不回收）；
// 条件化回写（status:'running' 谓词）防 TOCTOU：扫描后自然完成的会话不会被误杀。
export async function sweepTimedOutOrchestrationSessions(
  now: Date = new Date(),
  deps?: OrchestratorDeps
): Promise<{ scanned: number; swept: number }> {
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const cutoff = new Date(now.getTime() - DEFAULT_SESSION_TIMEOUT_MS)
  const stale = await prisma.orchestrationSession.findMany({
    where: { status: 'running', startedAt: { lt: cutoff } },
    select: { sessionId: true, workspaceId: true, workflowRunId: true }
  })

  let swept = 0
  for (const s of stale) {
    const claimed = await prisma.orchestrationSession.updateMany({
      where: { sessionId: s.sessionId, status: 'running' },
      data: {
        status: 'failed',
        failureReason: `session timeout (cron sweep, > ${Math.round(DEFAULT_SESSION_TIMEOUT_MS / 60000)}min)`,
        failedAt: now
      }
    })
    if (claimed.count === 0) continue
    swept++
    await activeWriteAuditLog({
      actor: 'system',
      action: 'orchestration.session.failed',
      targetType: 'orchestration',
      targetId: s.sessionId,
      detail: `Orchestration session ${s.sessionId} 超时（> ${Math.round(DEFAULT_SESSION_TIMEOUT_MS / 60000)}min），由 cron 巡检补偿器回收`,
      riskLevel: 'high',
      workspaceId: s.workspaceId,
      workflowRunId: s.workflowRunId
    })
  }
  return { scanned: stale.length, swept }
}

// ─── 核心函数：resumeOrchestrationSession ─────────────────────────────
export async function resumeOrchestrationSession(
  sessionId: string,
  workspaceId: string,
  approved: boolean,
  resumedBy: string,
  deps?: OrchestratorDeps
): Promise<OrchestrationSession> {
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const session = await prisma.orchestrationSession.findUnique({
    where: { sessionId }
  })
  if (!session) {
    throw new OrchestrationSessionNotFoundError(sessionId)
  }

  if (session.status !== 'waiting-human') {
    throw new Error(`Session is not waiting for human input: ${session.status}`)
  }

  if (!approved) {
    // approved=false：Session.status = 'cancelled'
    const updatedSession = await prisma.orchestrationSession.update({
      where: { sessionId },
      data: {
        status: 'cancelled',
        failedAt: new Date(),
        failureReason: 'Human approval rejected second batch execution'
      }
    })

    await activeWriteAuditLog({
      actor: resumedBy,
      action: 'orchestration.session.cancelled',
      targetType: 'orchestration',
      targetId: sessionId,
      detail: `Orchestration session ${sessionId} cancelled by human`,
      riskLevel: 'low',
      workspaceId
    })

    // P0-8 修复：同步写入 ExecutionEvent
    await writeOrchestratorExecutionEvent({
      taskId: `session-${sessionId}`,
      workflowRunId: session.workflowRunId || `session-${sessionId}`,
      workspaceId,
      eventType: 'session.cancelled',
      status: 'cancelled',
      detail: `Orchestration session ${sessionId} cancelled by human`,
      sessionId,
      payloadContext: {
        resumedBy,
        failureReason: 'Human approval rejected second batch execution',
      },
    })

    return updatedSession
  } else {
    // approved=true：Session.status = 'running'
    await prisma.orchestrationSession.update({
      where: { sessionId },
      data: { status: 'running' }
    })

    const subAgentIds = JSON.parse(session.subAgentIds as string) as string[]
    
    // 获取已经执行过的子任务
    const existingTasks = await prisma.subAgentTask.findMany({
      where: { sessionId }
    })
    const executedAgentIds = existingTasks.map(t => t.agentId)
    const remainingAgentIds = subAgentIds.filter(id => !executedAgentIds.includes(id))

    const successResults: Array<{ agentId: string; output: Record<string, unknown> }> = []
    
    // 加载已有完成的任务结果
    const completedTasks = existingTasks.filter(t => t.status === 'completed')
    for (const t of completedTasks) {
      successResults.push({ agentId: t.agentId, output: (t.output as Record<string, unknown>) || {} })
    }

    // 顺序执行剩余的
    let pipelineInput = (session.inputContext as Record<string, unknown>) || {}
    for (const res of successResults) {
      pipelineInput = { ...pipelineInput, ...res.output }
    }

    for (const agentId of remainingAgentIds) {
      const instruction = `Process task for goal: ${session.goal}`
      const task = await dispatchSubAgentTask(
        sessionId,
        agentId,
        instruction,
        pipelineInput,
        workspaceId,
        undefined,
        deps
      )
      pipelineInput = { ...pipelineInput, ...(task.output as Record<string, unknown>) }
      successResults.push({ agentId, output: task.output as Record<string, unknown> })
    }

    // 合并结果
    const mergeStrategy = RESULT_MERGE_STRATEGY_DEFAULT
    const mergedOutput = deps?.mergeResults
      ? deps.mergeResults(successResults, mergeStrategy)
      : mergeSubAgentResults(successResults, mergeStrategy)

    const updatedSession = await prisma.orchestrationSession.update({
      where: { sessionId },
      data: {
        status: 'completed',
        mergedOutput: mergedOutput as Prisma.InputJsonValue,
        completedAt: new Date()
      }
    })

    await activeWriteAuditLog({
      actor: resumedBy,
      action: 'orchestration.session.completed',
      targetType: 'orchestration',
      targetId: sessionId,
      detail: `Orchestration session ${sessionId} completed after human approval`,
      riskLevel: 'low',
      workspaceId
    })

    // P0-8 修复：同步写入 ExecutionEvent
    await writeOrchestratorExecutionEvent({
      taskId: `session-${sessionId}`,
      workflowRunId: session.workflowRunId || `session-${sessionId}`,
      workspaceId,
      eventType: 'session.completed',
      status: 'completed',
      detail: `Orchestration session ${sessionId} completed after human approval`,
      sessionId,
      payloadContext: {
        resumedBy,
        totalTasks: successResults.length,
        approved: true,
      },
    })

    return updatedSession
  }
}

// ─── 核心函数：getOrchestrationSession ────────────────────────────────
export async function getOrchestrationSession(
  sessionId: string,
  workspaceId: string
): Promise<OrchestrationSession | null> {
  return await prisma.orchestrationSession.findFirst({
    where: { sessionId, workspaceId },
    include: { subAgentTasks: true }
  })
}

/**
 * [Hermes 层] 多 Agent 任务并行性评估
 * 分析多个任务的依赖关系，返回可并行组和必须串行组，
 * 以及给用户的专业建议文本。
 * 域：Hermes Control Kernel - Orchestration Policy
 */
export function assessParallelizability(
  tasks: Array<{
    taskId: string;
    agentId: string;
    agentName: string;
    goal: string;
    riskLevel?: string;
    automationLevel?: string;
    dependsOn?: string[]; // taskId 列表
  }>
): {
  parallelGroups: string[][]; // 可同时执行的 taskId 组
  sequentialChains: string[][]; // 必须串行的 taskId 链
  advice: string; // 给用户的中文建议
  hasHighRiskConflict: boolean;
} {
  // 构建依赖图，拓扑分层
  const layers: string[][] = [];
  const resolved = new Set<string>();
  const remaining = [...tasks];
  const MAX_ITER = tasks.length + 1;
  let iter = 0;

  while (remaining.length > 0 && iter < MAX_ITER) {
    iter++;
    const layer = remaining.filter((t) => {
      const deps = t.dependsOn ?? [];
      return deps.every((d) => resolved.has(d));
    });
    if (layer.length === 0) break; // 环形依赖，停止
    layers.push(layer.map((t) => t.taskId));
    layer.forEach((t) => resolved.add(t.taskId));
    layer.forEach((t) => {
      const idx = remaining.indexOf(t);
      if (idx >= 0) remaining.splice(idx, 1);
    });
  }

  // 可并行组 = 每层内部（同层可同时运行）
  const parallelGroups = layers.filter((l) => l.length > 1);
  // 串行链 = 跨层依赖链（仅当 layers > 1 时才有意义，单层单任务不构成串行依赖）
  const sequentialChains = layers.length > 1
    ? layers.filter((l) => l.length === 1)
    : [];

  // 高危冲突检测：同时有 2+ 个 L3/L4 任务待批
  const highRiskTasks = tasks.filter(
    (t) =>
      t.automationLevel === "L3" ||
      t.automationLevel === "L4" ||
      t.riskLevel === "high" ||
      t.riskLevel === "critical"
  );
  const hasHighRiskConflict = highRiskTasks.length >= 2;

  // 生成建议文本
  const lines: string[] = [];
  if (parallelGroups.length > 0) {
    const names = parallelGroups
      .flat()
      .map((id) => tasks.find((t) => t.taskId === id)?.agentName ?? id)
      .join("、");
    lines.push(`✅ 可并行执行：${names}（任务间无数据依赖）`);
  }
  if (sequentialChains.length > 0) {
    lines.push(
      `⚠️ 建议串行：存在 ${layers.length} 个执行阶段，请按顺序等待前置任务完成后再触发后续任务。`
    );
  }
  if (hasHighRiskConflict) {
    lines.push(
      `🔴 高危提醒：当前有 ${highRiskTasks.length} 个高风险任务（L3/L4）同时等待审批，建议逐一审批，避免决策疲劳导致误操作。`
    );
  }
  if (lines.length === 0) {
    lines.push("ℹ️ 当前任务数量较少，可正常下发，无特殊并行限制。");
  }

  return {
    parallelGroups,
    sequentialChains,
    advice: lines.join("\n"),
    hasHighRiskConflict,
  };
}
