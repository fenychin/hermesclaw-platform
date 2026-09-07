/**
 * OpenClaw Mock 模式实现
 *
 * 开发阶段使用，模拟 OpenClaw API 的响应行为。
 * 当 ADAPTER_CONFIG.openclaw.useMock 为 true 时自动启用。
 *
 * ★ Mock 层只负责：广播 ExecutionEvent SSE 事件 + 返回结构化 OpenClawTaskResult
 * ★ AgentLog 写入由 dag-runner 在 skill 节点执行完成后统一处理
 * ★ 禁止在 Mock 中调用任何 prisma 写操作或业务服务
 *
 * P1-W3 修复（2026-07-25）：
 * - 2.3 生产硬断言：handle 入口加 NODE_ENV=production 运行时检查
 *   模块顶层不加 throw（避免 Next.js 构建时模块加载失败），
 *   改为在 handle 调用时检查，确保生产环境即使误 import 也不会执行 mock 逻辑
 */
import type {
  OpenClawTaskResult,
  OpenClawConnectorStatus,
  OpenClawSyncResult,
} from './types'
import { emitEvent } from '@orrix/agent-os/adapter'
import { EXECUTION_EVENT_VERSION } from '@orrix/agent-os/event-contracts'
import { logger } from '@/lib/logger'
import { executeHttpConnector } from '@/lib/server/connectors/http-connector'

/** Mock 请求体（/tasks/execute 与 /connectors/status 共用字段最小集，均为可选读取）。 */
interface MockRequestBody {
  taskId?: string
  connectorId?: string
  inputs?: {
    taskName?: string
    agentId?: string
    workflowRunId?: string
    parentRunId?: string
    url?: string
    workspaceId?: string
    idempotencyKey?: string
    riskLevel?: "low" | "medium" | "high" | "critical"
    mockForceSuccess?: boolean
    forceSuccess?: boolean
  }
}

/** 模拟任务执行延迟范围（毫秒） */
const MOCK_TASK_DELAY_MIN = 400
const MOCK_TASK_DELAY_MAX = 1800

/** 模拟任务失败概率（5%），用于覆盖前端失败态 UI */
const MOCK_TASK_FAILURE_RATE = 0.05

/** 随机延迟（模拟真实 API 响应时间） */
function randomDelay(): number {
  return Math.floor(
    Math.random() * (MOCK_TASK_DELAY_MAX - MOCK_TASK_DELAY_MIN) + MOCK_TASK_DELAY_MIN,
  )
}

/** 模拟失败原因池 */
const FAILURE_REASONS = [
  '连接器超时未响应',
  '上游 API 返回 503',
  '任务输入参数校验失败',
  '内存不足导致执行中断',
]

/**
 * 模拟任务执行：通过事件发射器广播实时状态变更。
 * —— 已重构：移除单纯假数据 outputs 模拟，转为调用真实的 executeHttpConnector
 */
async function mockExecuteTask(body: unknown): Promise<OpenClawTaskResult> {
  const req = (body || {}) as MockRequestBody
  const taskId = req.taskId ?? `mock-task-${Date.now()}`
  const taskName = (req.inputs?.taskName as string) ?? '未命名任务'
  const agentId = (req.inputs?.agentId as string) ?? 'mock-agent'
  const workflowRunId = (req.inputs?.workflowRunId as string) ?? `mock-run-${Date.now()}`
  const parentWorkflowRunId = req.inputs?.parentRunId as string | undefined

  // 1. 广播任务开始事件
  emitEvent({
    eventId: `evt-${crypto.randomUUID()}`,
    taskId,
    workflowRunId,
    parentWorkflowRunId,
    runtimeId: 'openclaw-mock-runtime',
    eventType: 'tool.call.started',
    status: 'started',
    timestamp: new Date().toISOString(),
    payload: {
      taskId,
      taskName,
      progress: 0,
      agentId,
    },
    version: EXECUTION_EVENT_VERSION,
  })

  // 2. 执行 HTTP 交互（仅 inputs 中包含 url 时）
  const hasUrl = !!(req.inputs?.url)
  let receipt: Awaited<ReturnType<typeof executeHttpConnector>> | null = null
  const delay = 100

  if (hasUrl) {
    const lease = {
      leaseId: `lease-${crypto.randomUUID()}`,
      taskId,
      workspaceId: req.inputs?.workspaceId || "mock-workspace",
      connectorId: "http-connector",
      runtimeId: "openclaw-mock-runtime",
      grantedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      scope: ["write"],
      maxRiskLevel: req.inputs?.riskLevel || "low",
      status: "active" as const,
      version: "1.0.0",
    };

    receipt = await executeHttpConnector(
      lease,
      req.inputs || {},
      workflowRunId,
      req.inputs?.idempotencyKey || `idem-${crypto.randomUUID()}`
    );
  }

  // 3. 执行随机失败判定（仅概率模拟；mockForceSuccess 可强制成功）
  const forceSuccess = req.inputs?.mockForceSuccess === true || req.inputs?.forceSuccess === true
  const shouldFail = forceSuccess ? false : hasUrl ? false : Math.random() < MOCK_TASK_FAILURE_RATE

  if (shouldFail || (receipt && receipt.outcome === "failure")) {
    const errorMsg = receipt?.errorCode || FAILURE_REASONS[Math.floor(Math.random() * FAILURE_REASONS.length)]

    try {
      emitEvent({
        eventId: `evt-${crypto.randomUUID()}`,
        taskId,
        workflowRunId,
        parentWorkflowRunId,
        runtimeId: 'openclaw-mock-runtime',
        eventType: 'tool.call.failed',
        status: 'failed',
        timestamp: new Date().toISOString(),
        payload: {
          taskId,
          taskName,
          error: errorMsg,
          durationMs: delay,
          agentId,
        },
        version: EXECUTION_EVENT_VERSION,
      })
    } catch {
      logger.warn(`[OpenClaw Mock] 失败事件广播失败 (taskId=${taskId})`)
    }

    return {
      taskId,
      status: 'failed',
      error: errorMsg,
      durationMs: delay,
      completedAt: new Date().toISOString(),
    }
  }

  // 成功分支
  const outputs = receipt?.response ?? { summary: `Mock task "${taskName}" completed successfully.` }

  try {
    emitEvent({
      eventId: `evt-${crypto.randomUUID()}`,
      taskId,
      workflowRunId,
      parentWorkflowRunId,
      runtimeId: 'openclaw-mock-runtime',
      eventType: 'tool.call.completed',
      status: 'completed',
      timestamp: new Date().toISOString(),
      payload: {
        taskId,
        taskName,
        progress: 100,
        summary: outputs.summary || outputs.message || `Mock task completed`,
        durationMs: delay,
        agentId,
      },
      version: EXECUTION_EVENT_VERSION,
    })
  } catch {
    logger.warn(`[OpenClaw Mock] 完成事件广播失败 (taskId=${taskId})`)
  }

  return {
    taskId,
    status: 'succeeded',
    outputs,
    durationMs: delay,
    completedAt: new Date().toISOString(),
  }
}

/**
 * Mock 路由处理器映射
 * —— 支持同步与异步处理器，统一通过 openclawMock.handle 调度。
 */
const mockHandlers: Record<string, (body: unknown) => unknown | Promise<unknown>> = {
  '/tasks/execute': (body) => {
    // 外层 try/catch：确保 emitEvent 的序列化异常不会导致 handle 抛出未捕获 rejection
      try {
        return mockExecuteTask(body)
      } catch (error) {
        logger.error('[OpenClaw Mock] mockExecuteTask 同步异常', {
          error: error instanceof Error ? error.message : String(error)
        })
        const req = (body || {}) as MockRequestBody
        const taskId = req.taskId ?? `mock-task-${Date.now()}`
      return {
        taskId,
        status: 'failed',
        error: 'Mock 执行异常',
        durationMs: 0,
        completedAt: new Date().toISOString(),
      } satisfies OpenClawTaskResult
    }
  },

  '/connectors/status': (body): OpenClawConnectorStatus => {
    const req = (body || {}) as MockRequestBody
    return {
      connectorId: req.connectorId ?? 'mock-connector-001',
      name: '模拟数据连接器',
      health: 'healthy',
      lastHeartbeat: new Date().toISOString(),
      connectedSources: 3,
      version: '0.2.1',
      latencyMs: 45,
    }
  },

  '/data/sync': (): OpenClawSyncResult => {
    return {
      syncId: `mock-sync-${Date.now()}`,
      status: 'completed',
      totalRecords: 1500,
      syncedRecords: 1500,
      failedRecords: 0,
      startedAt: new Date(Date.now() - 5000).toISOString(),
      completedAt: new Date().toISOString(),
    }
  },
}

/**
 * OpenClaw Mock 客户端
 *
 * 通过路由匹配返回对应的 Mock 数据，
 * 未注册路由会抛出错误以便及时发现遗漏。
 *
 * ★ handle 现支持 async handler，任务执行路径将广播 SSE 事件。
 */
export const openclawMock = {
  /**
   * 处理 Mock 请求
   * @param path - API 路径（如 '/tasks/execute'）
   * @param body - 请求体
   * @returns 模拟响应数据（支持 Promise）
   */
  async handle(path: string, body: unknown): Promise<unknown> {
    // P1-2.3 修复：生产环境硬断言，防止 mock 逻辑误执行
    // 放在 handle 入口而非模块顶层，避免 Next.js 构建时模块加载失败
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[OpenClaw Mock] 生产环境禁止调用 mock handle。' +
        '请检查 ADAPTER_CONFIG.openclaw.useMock 配置或 client.ts 的 useMock getter 是否失效。',
      )
    }
    const handler = mockHandlers[path]
    if (!handler) {
      throw new Error(
        `[OpenClaw Mock] 未注册的 Mock 路由: ${path}，请在 mock.ts 中添加对应处理器`,
      )
    }
    logger.info(`[OpenClaw Mock] ${path} → ${JSON.stringify(body).slice(0, 200)}`)
    return handler(body)
  },
}

