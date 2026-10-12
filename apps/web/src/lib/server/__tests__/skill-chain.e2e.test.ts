/**
 * 子任务3 端到端集成测试：全链路串联
 *
 * 验证"分析询盘"点击 → session open → memory 检索 → skill 调用 → 结果反馈 → learnedSkillDraft 生成
 * 的最小闭环。
 *
 * 测试策略：
 *   - Mock prisma + openclawClient + 外部依赖
 *   - 不发起真实 HTTP 请求（这是单元级 e2e，验证调用链契约而非路由层）
 *   - 断言每个环节的副作用（DB 写入、审计日志、MemoryAccessLog）
 *   - 任何一环节缺失或降级为 mock，视为未完成
 *
 * 依据：
 *   - AGENTS.md §5.1：进化闭环 = 执行 → 反馈 → 评估 → 提案 → 审批
 *   - 子任务1 Session 修复：writeCognitiveSessionDual
 *   - 子任务2 Memory 修复：searchMemory + recordAccess
 *   - 子任务3 Skills 修复：executeSkillNode + recordSkillDraftTrigger + LearnedSkillDraft
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ApprovalTriggerReason } from '@orrix/agent-os/event-contracts'

// ============================================================
// Mock 基础设施
// ============================================================

const memoryStore = new Map<string, any>()
const memoryAccessLogStore: any[] = []
const learnedSkillDraftStore = new Map<string, any>()
const cognitiveSessionStore = new Map<string, any>()
const orchestrationSessionStore = new Map<string, any>()
const auditLogStore: any[] = []
const skillStore = new Map<string, any>()
const harnessProposalStore = new Map<string, any>()
const approvalCheckpointStore = new Map<string, any>()

vi.mock('@/lib/prisma', () => {
  const mockPrisma = {
    memory: {
      create: vi.fn(async ({ data, select }: any) => {
        const row = { ...data, id: data.id || `mem-${Date.now()}` }
        memoryStore.set(row.id, row)
        return select?.id ? { id: row.id } : row
      }),
      findMany: vi.fn(async ({ where, take }: any) => {
        let results = Array.from(memoryStore.values()).filter(
          (m) => m.workspaceId === where.workspaceId && m.status === 'active',
        )
        if (where.OR) {
          results = results.filter((m) => {
            return where.OR.some((cond: any) => {
              if (cond.content?.contains) return m.content?.includes(cond.content.contains)
              if (cond.summary?.contains) return m.summary?.includes(cond.summary.contains)
              return false
            })
          })
        }
        return results.slice(0, take || 20)
      }),
    },
    memoryAccessLog: {
      create: vi.fn(async ({ data }: any) => {
        memoryAccessLogStore.push(data)
        return data
      }),
    },
    learnedSkillDraft: {
      create: vi.fn(async ({ data, select }: any) => {
        const row = { ...data, id: `cuid-${Date.now()}` }
        learnedSkillDraftStore.set(row.skillDraftId, row)
        return select?.skillDraftId
          ? { skillDraftId: row.skillDraftId, id: row.id }
          : row
      }),
    },
    hermesCognitiveSession: {
      upsert: vi.fn(async ({ where, create }: any) => {
        const id = where.cognitiveSessionId
        const row = { ...create, cognitiveSessionId: id }
        cognitiveSessionStore.set(id, row)
        return row
      }),
    },
    orchestrationSession: {
      create: vi.fn(async ({ data }: any) => {
        const key = data.sessionId || data.id || `orch-${Date.now()}`
        orchestrationSessionStore.set(key, data)
        return data
      }),
      findUnique: vi.fn(async () => null), // 默认不存在，触发 create 路径
      update: vi.fn(async ({ where, data }: any) => {
        const existing = orchestrationSessionStore.get(where.sessionId)
        const updated = { ...existing, ...data }
        orchestrationSessionStore.set(where.sessionId, updated)
        return updated
      }),
    },
    workflowSession: {
      upsert: vi.fn(async ({ where, create }: any) => {
        return { ...create, sessionId: where.sessionId }
      }),
    },
    skill: {
      findUnique: vi.fn(async ({ where }: any) => skillStore.get(where.id) || null),
    },
    harnessProposal: {
      findFirst: vi.fn(async ({ where }: any) => {
        for (const [id, p] of harnessProposalStore.entries()) {
          if (p.workspaceId === where.workspaceId && p.status === 'approved' && p.targetSkillId === where.targetSkillId) {
            return { proposalId: id }
          }
        }
        return null
      }),
    },
    toolRegistry: {
      findFirst: vi.fn(async () => null), // 默认无 ToolRegistry，跳过 grant 校验
    },
    approvalCheckpoint: {
      create: vi.fn(async ({ data }: any) => {
        approvalCheckpointStore.set(data.checkpointId, data)
        return data
      }),
      findUnique: vi.fn(async ({ where }: any) => approvalCheckpointStore.get(where.checkpointId) || null),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        auditLogStore.push(data)
        return data
      }),
      findFirst: vi.fn(async () => null),
    },
  }
  return { prisma: mockPrisma }
})

vi.mock('@/lib/server/audit', () => ({
  writeAuditLog: vi.fn(async (input: any) => {
    auditLogStore.push(input)
    return undefined
  }),
}))

vi.mock('@/lib/server/approval', () => ({
  createApprovalCheckpoint: vi.fn(async (input: any, deps?: any) => {
    const checkpoint = {
      checkpointId: input.checkpointId || `acp-mock-${Date.now()}`,
      workspaceId: input.workspaceId,
      decision: 'pending',
      riskLevel: input.riskLevel,
      automationLevel: input.automationLevel,
      actionSummary: input.actionSummary,
      triggerReason: input.triggerReason,
      inputSnapshot: input.inputSnapshot,
      policySnapshotVersion: input.policySnapshotVersion,
      expiresAt: input.expiresAt,
      requestedAt: new Date(),
    }
    approvalCheckpointStore.set(checkpoint.checkpointId, checkpoint)
    // 调用 deps.writeAuditLog 模拟真实 approval.ts 行为
    if (deps?.writeAuditLog) {
      await deps.writeAuditLog({
        actor: input.creator || 'system',
        action: 'approval.requested',
        targetType: 'approval',
        targetId: checkpoint.checkpointId,
        detail: input.actionSummary,
        riskLevel: input.riskLevel,
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
      })
    }
    return checkpoint
  }),
  decideApprovalCheckpoint: vi.fn(async (id: string, decision: string) => {
    const cp = approvalCheckpointStore.get(id)
    if (cp) {
      cp.decision = decision
      cp.decidedAt = new Date()
    }
    return cp || { checkpointId: id, decision }
  }),
}))

vi.mock('@/lib/server/agent-log', () => ({
  writeAgentLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/adapters/openclaw/client', () => ({
  openclawClient: {
    executeTask: vi.fn(async (envelope: any) => ({
      taskId: envelope.taskId,
      outcome: 'success',
      response: {
        result: { analysis: '询盘分析结果：客户意向高，建议报价 $1500' },
        summary: '询盘分析完成',
        confidence: 0.45, // 低于阈值，触发自学习
        _meta: { provider: 'deepseek', model: 'deepseek-chat' },
      },
      receiptHash: 'hash-mock',
      timestamp: new Date().toISOString(),
    })),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// Mock file system reads for AGENTS.md / SKILL.md
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal() as any
  return {
    ...actual,
    readFileSync: vi.fn((path: string, ...args: any[]) => {
      if (typeof path === 'string' && path.includes('AGENTS.md')) {
        return '# AGENTS.md mock for testing'
      }
      if (typeof path === 'string' && path.includes('SKILL.md')) {
        return '# SKILL.md mock for testing'
      }
      return actual.readFileSync(path, ...args)
    }),
  }
})

// ============================================================
// 测试用例
// ============================================================

describe('[E2E] 全链路串联测试：session → memory → skill → learnedSkillDraft', () => {
  beforeEach(() => {
    // 重置所有 store
    memoryStore.clear()
    memoryAccessLogStore.length = 0
    learnedSkillDraftStore.clear()
    cognitiveSessionStore.clear()
    orchestrationSessionStore.clear()
    auditLogStore.length = 0
    skillStore.clear()
    harnessProposalStore.clear()
    approvalCheckpointStore.clear()

    // 重置环境变量
    delete process.env.SKILL_AUTOLEARN_ENABLED
    delete process.env.MEMORY_USE_RELEVANCE_RANK
    delete process.env.SESSION_ADAPTER_USE_RUNTIME_POOL

    // 准备测试数据：Skill
    skillStore.set('skill-inquiry-analysis', {
      id: 'skill-inquiry-analysis',
      workspaceId: 'ws-e2e',
      name: 'inquiry-analysis',
      description: '询盘分析技能',
      version: 'v1.0.0',
      category: 'foreign-trade',
      automationLevel: 'L3',
      status: 'active',
    })

    // 准备测试数据：HarnessProposal（L3 审批已通过）
    harnessProposalStore.set('hep-001', {
      id: 'hep-001',
      proposalId: 'HEP-001',
      workspaceId: 'ws-e2e',
      status: 'approved',
      targetSkillId: 'skill-inquiry-analysis',
    })

    // 准备测试数据：Memory（已有的询盘历史记忆）
    memoryStore.set('mem-001', {
      id: 'mem-001',
      workspaceId: 'ws-e2e',
      type: 'mid',
      content: '客户 ABC 公司曾于 2026-06 询盘 RFQ-001，最终成交 $1200',
      summary: 'ABC 公司历史询盘记录',
      status: 'active',
      createdAt: new Date('2026-06-15'),
    })
  })

  afterEach(() => {
    delete process.env.SKILL_AUTOLEARN_ENABLED
    delete process.env.MEMORY_USE_RELEVANCE_RANK
    delete process.env.SESSION_ADAPTER_USE_RUNTIME_POOL
  })

  it('完整闭环：session open → memory 检索 → skill 调用 → learnedSkillDraft 生成', async () => {
    // 启用 Feature flags
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'
    process.env.MEMORY_USE_RELEVANCE_RANK = 'true'

    const workspaceId = 'ws-e2e'

    // ============================================================
    // 步骤1：Session open（子任务1 修复点：writeCognitiveSessionDual）
    // ============================================================
    const { writeCognitiveSessionDual } = await import('@/lib/server/session-migration-adapter')
    const sessionResult = await writeCognitiveSessionDual({
      cognitiveSessionId: 'sess-e2e-001',
      workspaceId,
      agentId: 'agent-e2e',
      status: 'active',
      industryId: 'foreign-trade',
      openReason: '用户点击分析询盘',
    })

    expect(sessionResult.cognitiveSession.cognitiveSessionId).toBe('sess-e2e-001')
    expect(cognitiveSessionStore.size).toBe(1)
    // 旧表旁路写入（过渡期）
    expect(orchestrationSessionStore.size).toBe(1)

    // ============================================================
    // 步骤2：Memory 检索（子任务2 修复点：searchMemory + recordAccess）
    // ============================================================
    const { MemoryService } = await import('@/lib/server/memory-service')
    const memories = await MemoryService.searchMemory(
      workspaceId,
      'ABC 公司',
      { topK: 5, sourceTaskId: 'task-e2e-001', sourceStep: 'memory.recall' },
    )

    // 断言：memory 检索成功
    expect(memories.length).toBeGreaterThan(0)
    expect(memories[0].content).toContain('ABC 公司')

    // 断言：recordAccess 被调用（子任务2 修复点）
    expect(memoryAccessLogStore.length).toBe(1)
    expect(memoryAccessLogStore[0].hit).toBe(true)
    expect(memoryAccessLogStore[0].recalledCount).toBe(1)
    expect(memoryAccessLogStore[0].sourceTaskId).toBe('task-e2e-001')

    // ============================================================
    // 步骤3：Skill 调用（子任务3 修复点：executeSkillNode）
    // ============================================================
    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')
    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')

    const node = {
      id: 'node-skill-1',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-e2e-001',
      workflowId: 'wf-e2e-001',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e', inquiryText: '请分析 ABC 公司的最新询盘' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId,
      industryId: 'foreign-trade',
    }

    const result = await executeSkillNode(node, ctx)

    // 断言：skill 执行完成（confidence=0.45 低于阈值，但 outcome=success）
    expect(result.status).toBe('completed')
    expect(result.output).toBeDefined()

    // 断言：openclawClient.executeTask 被调用
    expect(openclawClient.executeTask).toHaveBeenCalled()

    // ============================================================
    // 步骤4：LearnedSkillDraft 生成（子任务3 修复点：自学习触发）
    // ============================================================
    // 断言：因 confidence=0.45 < 0.7，触发自学习
    expect(learnedSkillDraftStore.size).toBe(1)

    const drafts = Array.from(learnedSkillDraftStore.values())
    const draft = drafts[0]

    expect(draft.sourceSkillId).toBe('skill-inquiry-analysis')
    expect(draft.workspaceId).toBe(workspaceId)
    expect(draft.sourceWorkflowRunId).toBe('run-e2e-001')
    expect(draft.status).toBe('pending_review')
    expect(draft.trigger).toContain('置信度')
    expect(draft.approvalCheckpointId).toMatch(/^acp-/)

    // 断言：_meta 中附带 learnedSkillDraftId（便于上游追溯）
    const outputMeta = (result.output as any)._meta
    expect(outputMeta.learnedSkillDraftId).toMatch(/^sld-/)

    // ============================================================
    // 步骤5：审计日志可追溯
    // ============================================================
    // 断言：skill.draft.trigger 审计日志已写入
    const skillDraftAudit = auditLogStore.find((a) => a.action === 'skill.draft.trigger')
    expect(skillDraftAudit).toBeDefined()
    expect(skillDraftAudit.targetType).toBe('learned_skill_draft')
    expect(skillDraftAudit.workspaceId).toBe(workspaceId)
    expect(skillDraftAudit.workflowRunId).toBe('run-e2e-001')

    // 断言：approval.requested 审计日志已写入（通过 createApprovalCheckpoint）
    const approvalAudit = auditLogStore.find((a) => a.action === 'approval.requested')
    expect(approvalAudit).toBeDefined()

    // 断言：ApprovalCheckpoint 已创建
    expect(approvalCheckpointStore.size).toBeGreaterThanOrEqual(1)
    const checkpoint = Array.from(approvalCheckpointStore.values())[0]
    expect(checkpoint.workspaceId).toBe(workspaceId)
    expect(checkpoint.triggerReason).toBe(ApprovalTriggerReason.SKILL_DRAFT_REVIEW)
    expect(checkpoint.automationLevel).toBe('L2')
  })

  it('Feature flag 关闭时不触发自学习（回滚路径验证）', async () => {
    // 确保Feature flag 关闭
    process.env.SKILL_AUTOLEARN_ENABLED = 'false'

    const workspaceId = 'ws-e2e'

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')

    const node = {
      id: 'node-skill-2',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-e2e-002',
      workflowId: 'wf-e2e-002',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId,
      industryId: 'foreign-trade',
    }

    await executeSkillNode(node, ctx)

    // 断言：Feature flag 关闭时不生成 LearnedSkillDraft
    expect(learnedSkillDraftStore.size).toBe(0)
  })

  it('Skill 执行失败时触发自学习（失败信号触发）', async () => {
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'

    // Mock openclawClient 返回失败
    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')
    vi.mocked(openclawClient.executeTask).mockResolvedValueOnce({
      taskId: 'task-fail-001',
      outcome: 'failure',
      errorCode: 'LLM_TIMEOUT',
      response: {},
      receiptHash: 'hash-fail',
      timestamp: new Date().toISOString(),
    } as any)

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')

    const node = {
      id: 'node-skill-3',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-e2e-003',
      workflowId: 'wf-e2e-003',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId: 'ws-e2e',
      industryId: 'foreign-trade',
    }

    const result = await executeSkillNode(node, ctx)

    // 断言：skill 执行失败
    expect(result.status).toBe('failed')

    // 断言：失败触发自学习
    expect(learnedSkillDraftStore.size).toBe(1)
    const draft = Array.from(learnedSkillDraftStore.values())[0]
    expect(draft.trigger).toContain('技能执行失败')
    expect(draft.trigger).toContain('LLM_TIMEOUT')
  })

  // ============================================================
  // 阈值边界测试（补充确认点2）
  // ============================================================
  it('confidence 边界：0.69 触发自学习（< 0.7）', async () => {
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'
    learnedSkillDraftStore.clear()

    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')
    vi.mocked(openclawClient.executeTask).mockResolvedValueOnce({
      taskId: 'task-boundary-low',
      outcome: 'success',
      response: {
        result: { analysis: '边界测试 - 低置信度' },
        summary: '置信度边界测试',
        confidence: 0.69, // < 0.7 触发
        _meta: { provider: 'mock', model: 'mock' },
      },
      receiptHash: 'hash-boundary-low',
      timestamp: new Date().toISOString(),
    } as any)

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')
    const { CONFIDENCE_THRESHOLD } = await import('@/lib/server/workflow/skill-executor')

    // 验证阈值确认为 0.7（硬编码常量）
    expect(CONFIDENCE_THRESHOLD).toBe(0.7)

    const node = {
      id: 'node-skill-boundary-low',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-boundary-low',
      workflowId: 'wf-boundary',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId: 'ws-e2e',
      industryId: 'foreign-trade',
    }

    await executeSkillNode(node, ctx)

    // 断言：confidence=0.69 < 0.7 触发自学习
    expect(learnedSkillDraftStore.size).toBe(1)
    const draft = Array.from(learnedSkillDraftStore.values())[0]
    expect(draft.trigger).toContain('置信度')
    expect(draft.trigger).toContain('69')
  })

  it('confidence 边界：0.70 不触发自学习（== 阈值，严格小于）', async () => {
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'
    learnedSkillDraftStore.clear()

    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')
    vi.mocked(openclawClient.executeTask).mockResolvedValueOnce({
      taskId: 'task-boundary-eq',
      outcome: 'success',
      response: {
        result: { analysis: '边界测试 - 等于阈值' },
        summary: '置信度边界测试',
        confidence: 0.70, // == 0.7 不触发（严格 <）
        _meta: { provider: 'mock', model: 'mock' },
      },
      receiptHash: 'hash-boundary-eq',
      timestamp: new Date().toISOString(),
    } as any)

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')

    const node = {
      id: 'node-skill-boundary-eq',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-boundary-eq',
      workflowId: 'wf-boundary',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId: 'ws-e2e',
      industryId: 'foreign-trade',
    }

    const result = await executeSkillNode(node, ctx)

    // 断言：confidence=0.70 == 0.7 不触发自学习（严格 < 判断）
    expect(learnedSkillDraftStore.size).toBe(0)
    // 但 riskLevel 不升格（因为 0.70 不 < 0.7）
    expect(result.riskLevel).not.toBe('high')
  })

  it('confidence 边界：0.71 不触发自学习（> 阈值）', async () => {
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'
    learnedSkillDraftStore.clear()

    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')
    vi.mocked(openclawClient.executeTask).mockResolvedValueOnce({
      taskId: 'task-boundary-high',
      outcome: 'success',
      response: {
        result: { analysis: '边界测试 - 高置信度' },
        summary: '置信度边界测试',
        confidence: 0.71, // > 0.7 不触发
        _meta: { provider: 'mock', model: 'mock' },
      },
      receiptHash: 'hash-boundary-high',
      timestamp: new Date().toISOString(),
    } as any)

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')

    const node = {
      id: 'node-skill-boundary-high',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-boundary-high',
      workflowId: 'wf-boundary',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId: 'ws-e2e',
      industryId: 'foreign-trade',
    }

    await executeSkillNode(node, ctx)

    // 断言：confidence=0.71 > 0.7 不触发自学习
    expect(learnedSkillDraftStore.size).toBe(0)
  })

  it('confidence 边界：undefined 不触发自学习（无 confidence 字段）', async () => {
    process.env.SKILL_AUTOLEARN_ENABLED = 'true'
    learnedSkillDraftStore.clear()

    const { openclawClient } = await import('@/lib/server/adapters/openclaw/client')
    vi.mocked(openclawClient.executeTask).mockResolvedValueOnce({
      taskId: 'task-boundary-undef',
      outcome: 'success',
      response: {
        result: { analysis: '边界测试 - 无 confidence' },
        summary: '置信度边界测试',
        // 无 confidence 字段
        _meta: { provider: 'mock', model: 'mock' },
      },
      receiptHash: 'hash-boundary-undef',
      timestamp: new Date().toISOString(),
    } as any)

    const { executeSkillNode } = await import('@/lib/server/workflow/skill-executor')

    const node = {
      id: 'node-skill-boundary-undef',
      kind: 'skill' as const,
      name: '询盘分析',
      config: { skillId: 'skill-inquiry-analysis' },
    }

    const ctx = {
      runId: 'run-boundary-undef',
      workflowId: 'wf-boundary',
      trigger: 'user' as const,
      variables: { agentId: 'agent-e2e' },
      nodeOutputs: {},
      actor: 'user-e2e',
      depth: 0,
      workspaceId: 'ws-e2e',
      industryId: 'foreign-trade',
    }

    await executeSkillNode(node, ctx)

    // 断言：confidence=undefined 不触发自学习
    // （自学习条件是 confidence !== undefined && confidence < THRESHOLD）
    expect(learnedSkillDraftStore.size).toBe(0)
  })
})
