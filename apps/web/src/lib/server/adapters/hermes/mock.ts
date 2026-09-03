/**
 * Hermes Mock 模式实现
 *
 * 开发阶段使用，模拟 Hermes API 的响应行为。
 * 当 ADAPTER_CONFIG.hermes.useMock 为 true 时自动启用。
 *
 * P1-W3 修复（2026-07-25）：
 * - 2.2 生产硬断言：handle 入口加 NODE_ENV=production 运行时检查
 *   模块顶层不加 throw（避免 Next.js 构建时模块加载失败），
 *   改为在 handle 调用时检查，确保生产环境即使误 import 也不会执行 mock 逻辑
 */

import type {
  HermesRunWorkflowResponse,
  HermesHarnessProposal,
  HermesMemoryReadResponse,
  HermesSessionIdentifier,
  HermesHealthCheckResponse,
} from './types'

/** Mock 内存存储（模拟记忆层） */
const mockMemoryStore = new Map<string, { value: unknown; writtenAt: string }>()

/** Mock 路由处理器映射 */
const mockHandlers: Record<string, (body: unknown) => unknown> = {
  '/workflows/run': (): HermesRunWorkflowResponse => ({
    executionId: 'mock-exec-001',
    status: 'completed',
    outputs: {
      summary: '模拟工作流执行完成',
      generatedContent: '这是 Mock 模式生成的示例内容',
      confidence: 0.92,
      timestamp: new Date().toISOString(),
    },
    durationMs: 1234,
  }),

  '/harness/evaluate': (): HermesHarnessProposal => ({
    proposalId: `HEP-${Date.now()}`,
    triggeredBy: '自动评估',
    problemStatement: '模拟检测到工具调用成功率低于阈值（82%），需要评估当前 Harness 配置',
    proposedChange: '建议调整超时阈值并增加重试机制，优化工具接入层的容错能力',
    riskLevel: 'medium',
    automationLevel: 'L2',
    requiresHumanApproval: true,
    estimatedImpact: '预计将工具调用成功率提升至 95% 以上，降低任务中断频率',
    createdAt: new Date().toISOString(),
  }),

  '/memory/write': (body): { success: boolean } => {
    const req = body as { key?: string; value?: unknown }
    if (req.key) {
      mockMemoryStore.set(req.key, {
        value: req.value,
        writtenAt: new Date().toISOString(),
      })
    }
    return { success: true }
  },

  '/memory/read': (body): HermesMemoryReadResponse => {
    const req = body as { key?: string; level?: string }
    const stored = req.key ? mockMemoryStore.get(req.key) : undefined
    return {
      key: req.key ?? '',
      value: stored?.value ?? null,
      level: (req.level as 'short' | 'mid' | 'long') ?? 'short',
      writtenAt: stored?.writtenAt,
    }
  },

  // ─── P2 新增 Mock 路由 ──────────────────────────────────

  '/sessions/create': (body): HermesSessionIdentifier => {
    const req = body as { agentId?: string; projectId?: string; workspaceId?: string }
    const sessionId = `mock-session-${Date.now()}`
    return {
      sessionId,
      agentId: req.agentId ?? 'mock-agent',
      projectId: req.projectId,
      workspaceId: req.workspaceId ?? 'default',
      createdAt: new Date().toISOString(),
    }
  },

  '/sessions/close': (): { archived: boolean } => {
    return { archived: true }
  },

  '/sessions/tool-calls': (): { accepted: boolean } => {
    return { accepted: true }
  },

  '/harness/report': (body): { reportId: string } => {
    const req = body as { reportId?: string }
    return { reportId: req.reportId ?? `mock-report-${Date.now()}` }
  },

  '/health': (): HermesHealthCheckResponse => {
    return { ok: true, version: 'mock-0.21.0', latencyMs: 0 }
  },
}

/**
 * Hermes Mock 客户端
 *
 * 通过路由匹配返回对应的 Mock 数据，
 * 未注册路由会抛出错误以便及时发现遗漏。
 */
export const hermesMock = {
  /**
   * 处理 Mock 请求
   * @param path - API 路径（如 '/workflows/run'）
   * @param body - 请求体
   * @returns 模拟响应数据
   */
  handle(path: string, body: unknown): unknown {
    // P1-2.2 修复：生产环境硬断言，防止 mock 逻辑误执行
    // 放在 handle 入口而非模块顶层，避免 Next.js 构建时模块加载失败
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        '[ORRIX Core Mock] 生产环境禁止调用 mock handle。' +
        '请检查 ADAPTER_CONFIG.hermes.useMock 配置或 client.ts 的 useMock getter 是否失效。',
      )
    }
    const handler = mockHandlers[path]
    if (!handler) {
      throw new Error(
        `[ORRIX Core Mock] 未注册的 Mock 路由: ${path}，请在 mock.ts 中添加对应处理器`
      )
    }
    console.info(`[ORRIX Core Mock] ${path} →`, JSON.stringify(body).slice(0, 200))
    return handler(body)
  },
}
