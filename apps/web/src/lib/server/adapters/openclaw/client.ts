/**
 * OpenClaw Client —— Hermes Kernel 编排层（v3.44.08-dev 修正标注）
 *
 * 本文件不是纯 HTTP 客户端，而是**编排层**，包含：
 * - skill vs http 路由决策（isSkill = actionType.startsWith('skill.')）
 * - skill 任务 → executeTaskLocally（调 local-executor.ts，含 prisma/llm-provider 依赖）
 * - 非 skill 任务 → HTTP /tasks/execute（版本路由 + Mock 降级 + 超时控制）
 * - 构造 ActionReceipt 返回
 *
 * packages 的 OpenClaw HTTP 传输层已拆除（2026-09，真实 Gateway 无 REST API），
 * 本文件的内联 HTTP 路径仅为历史兼容保留，skill 任务走 executeTaskLocally。
 * 详见 MIGRATION.md §3.2。
 *
 * v3.44.08-dev 修正：原标注"DEPRECATED 旧版 HTTP 客户端"错误。经 UIRR 审查（决策 #009），
 * OpenClawClient 是 Hermes Kernel 编排层，保留在 apps/web。
 */

import { ADAPTER_CONFIG } from '../../config/adapter-config'
import type {
  OpenClawExecuteTaskRequest,
  OpenClawTaskResult,
  OpenClawConnectorStatus,
  OpenClawSyncDataRequest,
  OpenClawSyncResult,
} from './types'
import { openclawMock } from './mock'
import type { TaskEnvelope } from '@orrix/agent-os/event-contracts'
import type { ActionReceipt } from '@orrix/agent-os/event-contracts'
import { ACTION_RECEIPT_VERSION } from '@orrix/agent-os/event-contracts'

import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'


const FALLBACK_SKILL_CONSTRAINTS = [
  '不得删除任何持久化数据',
  '不得修改系统配置或其他 Agent 的任务边界',
  '不得发送外部邮件或执行资金操作',
  '输出必须标注置信度，低置信度（< 0.7）时须明确警示',
].join('；')


/**
 * OpenClaw 统一 HTTP 客户端
 *
 * 遵循 AGENTS.md §4.3 受控工具接入规范：
 * - 所有请求均带版本头
 * - 错误响应抛出明确异常
 * - Mock 模式完全透明
 */
class OpenClawClient {
  private readonly config = ADAPTER_CONFIG.openclaw

  /**
   * 发送请求至 OpenClaw API
   * @param path - API 端点路径（不含版本前缀）
   * @param body - 请求体
   * @returns 响应数据
   */
  private async request<T>(path: string, body: unknown): Promise<T> {
    // Mock 模式：直接返回模拟数据，不发起网络请求
    if (this.config.useMock) {
      return openclawMock.handle(path, body) as T
    }

    const url = `${this.config.baseUrl}/v${this.config.version}${path}`

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenClaw-Version': this.config.version,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.timeout),
    })

    if (!res.ok) {
      const errorBody = await res.text().catch(() => '无法读取错误响应体')
      throw new Error(
        `[ORRIX Edge API 错误] ${res.status} ${res.statusText} — ${url}\n${errorBody}`
      )
    }

    return res.json() as T
  }

  /**
   * 本地执行大模型技能任务
   */
  private async executeTaskLocally(
    envelope: TaskEnvelope
  ): Promise<OpenClawTaskResult> {
    const { executeLocalTask } = await import('./local-executor')
    return executeLocalTask(envelope)
  }

  /**
   * 执行任务
   * @param envelope - 任务封装契约对象
   */
  async executeTask(
    envelope: TaskEnvelope
  ): Promise<ActionReceipt> {
    const isSkill = envelope.actionType.startsWith('skill.')

    let rawResult: OpenClawTaskResult
    // 技能任务：直接走本地执行器，不经过 OpenClaw Gateway（HTTP/mock）
    // — 本地执行器有完整的 SKILL.md 加载、治理规则注入、LLM 调用（或 Mock 降级）
    if (isSkill) {
      rawResult = await this.executeTaskLocally(envelope)
    } else {
      try {
        const req: OpenClawExecuteTaskRequest = {
          taskId: envelope.taskId,
          inputs: {
            ...envelope.input,
            workflowRunId: envelope.workflowRunId,
            workspaceId: envelope.workspaceId,
            agentId: envelope.agentId,
            actionType: envelope.actionType,
          },
        }
        rawResult = await this.request<OpenClawTaskResult>('/tasks/execute', req)
      } catch (error) {
        throw error
      }
    }

    const outcome: 'success' | 'failure' = rawResult.status === 'succeeded' ? 'success' : 'failure'

    return {
      receiptId: `rcpt-${crypto.randomUUID()}`,
      taskId: envelope.taskId,
      workflowRunId: envelope.workflowRunId,
      connectorId: envelope.actionType.split('.')[0] || 'openclaw',
      idempotencyKey: envelope.idempotencyKey,
      outcome,
      executedAt: new Date().toISOString(),
      response: rawResult.outputs || {},
      errorCode: rawResult.error,
      version: ACTION_RECEIPT_VERSION,
    }
  }

  /**
   * 查询连接器状态
   * @param connectorId - 连接器 ID
   */
  async getConnectorStatus(
    connectorId: string
  ): Promise<OpenClawConnectorStatus> {
    return this.request('/connectors/status', { connectorId })
  }

  /**
   * 触发数据同步
   * @param source - 数据源标识
   * @param target - 目标标识
   * @param options - 可选同步配置
   */
  async syncData(
    source: string,
    target: string,
    options?: { mode?: 'full' | 'incremental'; filters?: Record<string, unknown> }
  ): Promise<OpenClawSyncResult> {
    const req: OpenClawSyncDataRequest = {
      source,
      target,
      mode: options?.mode,
      filters: options?.filters,
    }
    return this.request('/data/sync', req)
  }
}

/** OpenClaw 客户端单例 */
export const openclawClient = new OpenClawClient()

