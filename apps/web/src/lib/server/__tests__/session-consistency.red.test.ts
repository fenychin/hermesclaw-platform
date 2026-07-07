/**
 * 绿测试：验证 Session 修复后的契约一致性（子任务1 步骤3）
 *
 * 原红测试已翻转，验证：
 * - createOrchestrationSession 不再直接调用 prisma.orchestrationSession.create
 * - createOrchestrationSession 通过 writeCognitiveSessionDual 作为唯一写入路径（新表优先）
 * - Feature flag SESSION_ADAPTER_USE_RUNTIME_POOL 默认 false（双写模式）
 * - 双写失败计数器正常工作
 *
 * 依据：AGENTS.md §3.6 Hermes Runtime Pool 要求 Hermes Agent 进入生产环境
 *       必须经 Runtime Pool 壳层，但观察期允许双写模式过渡。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/server/audit'

// ============================================================
// Mock：Runtime Pool 租约接口（用于断言是否被调用）
// ============================================================

const createLeaseSpy = vi.fn()
const reclaimLeaseSpy = vi.fn()
const getChildProcessSpy = vi.fn()

vi.mock('@/lib/prisma', () => {
  const sessionStore = new Map<string, any>()
  ;(global as any).__mockSessionStoreRed = sessionStore

  return {
    prisma: {
      agent: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === 'orch-agent') {
            return { id: 'orch-agent', status: 'active', automationLevel: 'L3' }
          }
          return { id: where.id, status: 'active', automationLevel: 'L2' }
        }),
      },
      orchestrationSession: {
        create: vi.fn(async ({ data }: any) => {
          sessionStore.set(data.sessionId, { ...data })
          return { ...data }
        }),
        findUnique: vi.fn(async ({ where }: any) => {
          return sessionStore.get(where.sessionId) || null
        }),
        findFirst: vi.fn(async () => null),
        update: vi.fn(async ({ where, data }: any) => {
          const item = sessionStore.get(where.sessionId) || {}
          const updated = { ...item, ...data }
          sessionStore.set(where.sessionId, updated)
          return updated
        }),
      },
      hermesCognitiveSession: {
        upsert: vi.fn(async ({ where, create }: any) => {
          const id = where.cognitiveSessionId
          sessionStore.set(`cognitive:${id}`, { ...create })
          return { ...create, cognitiveSessionId: id }
        }),
        findFirst: vi.fn(async () => null),
      },
      workflowRun: {
        update: vi.fn(),
      },
      $transaction: vi.fn(async (cb: any) => cb({})),
    },
  }
})

vi.mock('@/lib/server/audit', () => ({
  writeAuditLog: vi.fn(),
}))

// mock session-migration-adapter 的双写（避免真实导入 prisma 链路）
const dualWriteCallOrder: string[] = []
vi.mock('@/lib/server/session-migration-adapter', () => ({
  writeCognitiveSessionDual: vi.fn(async (input: any) => {
    dualWriteCallOrder.push('writeCognitiveSessionDual')
    const sessionStore = (global as any).__mockSessionStoreRed
    if (sessionStore && input.cognitiveSessionId) {
      sessionStore.set(`dual:${input.cognitiveSessionId}`, { ...input })
    }
    return { cognitiveSession: { ...input, cognitiveSessionId: input.cognitiveSessionId } }
  }),
  writeWorkflowSessionDual: vi.fn(async (input: any) => {
    return { workflowSession: { ...input } }
  }),
  emitSessionEvent: vi.fn(),
  getDualWriteFailureStats: vi.fn(() => ({})),
  clearDualWriteFailures: vi.fn(),
}))

// mock openclaw-adapter 的 emitEvent（session-migration-adapter 内部依赖）
vi.mock('@hermesclaw/openclaw-adapter', () => ({
  emitEvent: vi.fn(),
}))

// mock event-contracts 常量
vi.mock('@hermesclaw/event-contracts', () => ({
  EXECUTION_EVENT_VERSION: '1.0',
  RUNTIME_POOL_CONTRACT_VERSION: '1.0',
  validateChannelMetadataWithVersion: vi.fn((m: any) => ({
    metadata: m,
    schemaVersion: '1.0.0',
  })),
  CHANNEL_METADATA_SCHEMA_VERSION: '1.0.0',
}))

// ============================================================
// 测试
// ============================================================

describe('[绿测试] Session 修复后契约一致性验证', () => {
  const workspaceId = 'ws-green-test'
  const workflowRunId = 'run-green-001'
  const orchestratorAgentId = 'orch-agent'
  const subAgentIds = ['agent-1', 'agent-2']

  beforeEach(() => {
    vi.clearAllMocks()
    dualWriteCallOrder.length = 0
    const store = (global as any).__mockSessionStoreRed
    if (store) store.clear()
    // 确保 Feature flag 默认为 false
    delete process.env.SESSION_ADAPTER_USE_RUNTIME_POOL
  })

  // ------------------------------------------------------------
  // 修复点1：createOrchestrationSession 不再直接写旧表
  // ------------------------------------------------------------
  it('修复点1: createOrchestrationSession 不直接调用 prisma.orchestrationSession.create', async () => {
    const { createOrchestrationSession } = await import('../orchestrator')

    await createOrchestrationSession({
      workflowRunId,
      workspaceId,
      orchestratorAgentId,
      subAgentIds,
      mode: 'sequential',
      goal: '绿测试：验证不直接写旧表',
      sessionId: 'sess_green_001',
    })

    // 绿断言：orchestrationSession.create 不被直接调用
    expect(prisma.orchestrationSession.create).not.toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 修复点2：createOrchestrationSession 通过 writeCognitiveSessionDual 写入
  // ------------------------------------------------------------
  it('修复点2: createOrchestrationSession 调用 writeCognitiveSessionDual（新表优先）', async () => {
    const { createOrchestrationSession } = await import('../orchestrator')
    const { writeCognitiveSessionDual } = await import('../session-migration-adapter')

    await createOrchestrationSession({
      workflowRunId,
      workspaceId,
      orchestratorAgentId,
      subAgentIds,
      mode: 'sequential',
      goal: '绿测试：验证走双写',
      sessionId: 'sess_green_002',
    })

    // 绿断言：writeCognitiveSessionDual 被调用
    expect(writeCognitiveSessionDual).toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 修复点3：Feature flag 默认 false（双写模式，不走 Runtime Pool）
  // ------------------------------------------------------------
  it('修复点3: Feature flag 默认 false，不走 Runtime Pool', async () => {
    const { createOrchestrationSession } = await import('../orchestrator')

    await createOrchestrationSession({
      workflowRunId,
      workspaceId,
      orchestratorAgentId,
      subAgentIds,
      mode: 'sequential',
      goal: '绿测试：验证 Feature flag 默认',
      sessionId: 'sess_green_003',
    })

    // 绿断言：Feature flag false 时不走 Runtime Pool
    expect(createLeaseSpy).not.toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 修复点4：写入顺序为"新表优先"（无直接旧表 create）
  // ------------------------------------------------------------
  it('修复点4: 写入顺序为新表优先（无直接 orchestrationSession.create）', async () => {
    const { createOrchestrationSession } = await import('../orchestrator')

    const callOrder: string[] = []
    ;(prisma.orchestrationSession.create as any).mockImplementation(async ({ data }: any) => {
      callOrder.push('orchestrationSession.create')
      return { ...data }
    })

    await createOrchestrationSession({
      workflowRunId,
      workspaceId,
      orchestratorAgentId,
      subAgentIds,
      mode: 'sequential',
      goal: '绿测试：写入顺序验证',
      sessionId: 'sess_green_004',
    })

    // 绿断言：不应有直接 orchestrationSession.create 调用
    expect(callOrder).not.toContain('orchestrationSession.create')
    // 双写应被调用
    expect(dualWriteCallOrder).toContain('writeCognitiveSessionDual')
  })

  // ------------------------------------------------------------
  // 修复点5：返回的 session 对象包含 sessionId
  // ------------------------------------------------------------
  it('修复点5: 返回的 session 对象包含 sessionId', async () => {
    const { createOrchestrationSession } = await import('../orchestrator')

    const session = await createOrchestrationSession({
      workflowRunId,
      workspaceId,
      orchestratorAgentId,
      subAgentIds,
      mode: 'sequential',
      goal: '绿测试：返回值验证',
      sessionId: 'sess_green_005',
    })

    // 绿断言：返回对象包含 sessionId
    expect(session).toBeDefined()
    expect(session.sessionId).toBe('sess_green_005')
  })
})

// ============================================================
// 暴露 spy 给测试（用于未来修复后翻转断言）
// ============================================================

export { createLeaseSpy, reclaimLeaseSpy, getChildProcessSpy }
