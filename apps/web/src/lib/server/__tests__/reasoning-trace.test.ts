import { createTrace, withTraceStep, finalizeTrace, saveReasoningTrace, getReasoningTrace } from '../reasoning-trace'
import { prisma } from '@/lib/prisma'
import { describe, test, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    reasoningTrace: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}))

beforeEach(() => {
  vi.mocked(prisma.reasoningTrace.upsert).mockReset()
  vi.mocked(prisma.reasoningTrace.findUnique).mockReset()
})

describe('withTraceStep', () => {

  test('业务成功时 step 状态为 passed', async () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1' })
    const result = await withTraceStep(
      trace,
      { type: 'intent.parse', label: '测试步骤' },
      async (step) => {
        step._pendingUpdate = { outputs: { foo: 'bar' } }
        return 'ok'
      }
    )
    expect(result).toBe('ok')
    expect(trace.steps).toHaveLength(1)
    expect(trace.steps[0].status).toBe('passed')
    expect(trace.steps[0].outputs).toEqual({ foo: 'bar' })
    expect(trace.steps[0].durationMs).toBeGreaterThanOrEqual(0)
  })

  test('业务抛错时 step 状态为 error，且业务异常正常向外传播', async () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1' })
    await expect(
      withTraceStep(
        trace,
        { type: 'guardrail.check', label: '护栏测试' },
        async () => { throw new Error('db connection failed') }
      )
    ).rejects.toThrow('db connection failed')

    expect(trace.steps[0].status).toBe('error')
    expect(trace.steps[0].outputs?.errorMessage).toContain('db connection failed')
    expect(trace.steps[0].completedAt).toBeDefined()
  })

  test('trace 为 null 时直接执行业务逻辑，不产生 trace', async () => {
    const result = await withTraceStep(
      null,
      { type: 'model.route', label: '空 trace 测试' },
      async () => 42
    )
    expect(result).toBe(42)
  })

  test('inputs 中的敏感字段被脱敏', async () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1' })
    await withTraceStep(
      trace,
      {
        type: 'connector.call',
        label: '脱敏测试',
        inputs: { username: 'admin', password: 'super-secret', data: 'hello' },
      },
      async () => 'done'
    )
    expect(trace.steps[0].inputs?.password).toBe('[REDACTED]')
    expect(trace.steps[0].inputs?.data).toBe('hello')
  })

  test('step._pendingUpdate.status = blocked 时正确写入', async () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1' })
    await withTraceStep(
      trace,
      { type: 'guardrail.check', label: '拦截测试' },
      async (step) => {
        step._pendingUpdate = {
          status: 'blocked',
          blockedReason: '超出 L3 自动化等级，需要人工审批',
        }
        return { blocked: true }
      }
    )
    expect(trace.steps[0].status).toBe('blocked')
    expect(trace.steps[0].blockedReason).toBe('超出 L3 自动化等级，需要人工审批')
  })

})

describe('createTrace —— UX-3 Trace ID 对齐', () => {
  test('未指定 traceId 时随机生成', () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1' })
    expect(trace.traceId).toBeTruthy()
    expect(trace.traceId).not.toBe('external-trace')
  })

  test('支持外部传入 traceId，保证前后端 ID 一致', () => {
    const trace = createTrace({
      conversationId: 'c1',
      workspaceId: 'w1',
      traceId: 'trace-external-123',
    })
    expect(trace.traceId).toBe('trace-external-123')
    expect(trace.conversationId).toBe('c1')
    expect(trace.workspaceId).toBe('w1')
  })
})

describe('saveReasoningTrace —— UX-3 trace 持久化', () => {
  test('使用 upsert 写入 trace，包含所有必填字段', async () => {
    const trace = createTrace({
      conversationId: 'conv-1',
      workspaceId: 'ws-1',
      messageId: 'msg-1',
      traceId: 'trace-1',
    })
    trace.steps = [{ id: 'step-1', type: 'llm.generate', label: '生成', status: 'passed', startedAt: new Date().toISOString() }]
    finalizeTrace(trace)

    vi.mocked(prisma.reasoningTrace.upsert).mockResolvedValueOnce({} as any)

    await saveReasoningTrace(trace)

    expect(prisma.reasoningTrace.upsert).toHaveBeenCalledWith({
      where: { traceId: 'trace-1' },
      create: {
        traceId: 'trace-1',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        workspaceId: 'ws-1',
        agentId: null,
        steps: trace.steps,
        totalDurationMs: expect.any(Number),
      },
      update: {
        steps: trace.steps,
        totalDurationMs: expect.any(Number),
      },
    })
  })

  test('幂等：同一 traceId 重复保存时更新 steps', async () => {
    const trace = createTrace({ conversationId: 'c1', workspaceId: 'w1', traceId: 'trace-idem' })
    trace.steps = [{ id: 'step-1', type: 'intent.parse', label: '解析', status: 'passed', startedAt: new Date().toISOString() }]

    vi.mocked(prisma.reasoningTrace.upsert).mockResolvedValueOnce({} as any)
    await saveReasoningTrace(trace)
    expect(prisma.reasoningTrace.upsert).toHaveBeenCalledTimes(1)

    vi.mocked(prisma.reasoningTrace.upsert).mockResolvedValueOnce({} as any)
    trace.steps[0].status = 'failed'
    await saveReasoningTrace(trace)
    expect(prisma.reasoningTrace.upsert).toHaveBeenCalledTimes(2)
    const lastCall = vi.mocked(prisma.reasoningTrace.upsert).mock.calls[1] as any
    expect(lastCall[0].where.traceId).toBe('trace-idem')
    expect(lastCall[0].update.steps[0].status).toBe('failed')
  })
})

describe('getReasoningTrace —— UX-3 trace 回放查询', () => {
  test('存在且 workspace 匹配时返回完整 trace', async () => {
    vi.mocked(prisma.reasoningTrace.findUnique).mockResolvedValueOnce({
      traceId: 'trace-1',
      conversationId: 'conv-1',
      messageId: 'msg-1',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      steps: [{ id: 's1', type: 'llm.generate', label: '生成' }],
      totalDurationMs: 1234,
      createdAt: new Date('2024-01-01T00:00:00Z'),
    } as any)

    const result = await getReasoningTrace('trace-1', 'ws-1')

    expect(result).not.toBeNull()
    expect(result?.traceId).toBe('trace-1')
    expect(result?.workspaceId).toBe('ws-1')
    expect(result?.steps).toHaveLength(1)
    expect(result?.totalDurationMs).toBe(1234)
  })

  test('记录不存在时返回 null', async () => {
    vi.mocked(prisma.reasoningTrace.findUnique).mockResolvedValueOnce(null)

    const result = await getReasoningTrace('trace-missing', 'ws-1')

    expect(result).toBeNull()
  })

  test('workspace 不匹配时返回 null（RBAC 隔离）', async () => {
    vi.mocked(prisma.reasoningTrace.findUnique).mockResolvedValueOnce({
      traceId: 'trace-1',
      workspaceId: 'ws-other',
      steps: [],
      createdAt: new Date(),
    } as any)

    const result = await getReasoningTrace('trace-1', 'ws-1')

    expect(result).toBeNull()
  })
})
