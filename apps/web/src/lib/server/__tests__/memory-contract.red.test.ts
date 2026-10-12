/**
 * 红测试：验证 Memory 检索/写入契约缺口（子任务2 步骤1）
 *
 * 目标：证明缺口真实存在，为后续修复提供"绿"基线。
 *
 * 本测试断言"现状有缺口"，修复后以下断言需翻转：
 * - "recordAccess 未被调用" → 修复后应改为"被调用"
 * - "searchMemory 返回顺序无相关性排序" → 修复后应改为"按权重排序"
 * - "MemoryRevision 契约不存在" → 修复后应改为"存在"
 *
 * 依据：AGENTS.md §2.1 Memory 管理权 + §3.5 推理透明化约定
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ============================================================
// Mock：prisma
// ============================================================

const memoryStore = new Map<string, any>()
const memoryAccessLogStore: any[] = []

vi.mock('@/lib/prisma', () => {
  const mockPrisma = {
    memory: {
      findMany: vi.fn(async ({ where, take }: any) => {
        let results = Array.from(memoryStore.values()).filter(
          (m) => m.workspaceId === where.workspaceId && m.status === 'active'
        )
        // 模拟 contains 匹配
        if (where.OR) {
          const query = where.OR[0]?.content?.contains
          if (query) {
            results = results.filter(
              (m) => m.content?.includes(query) || m.summary?.includes(query)
            )
          }
        }
        if (take) results = results.slice(0, take)
        return results
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        const memory = { ...data, id }
        memoryStore.set(id, memory)
        return memory
      }),
    },
    memoryRevision: {
      create: vi.fn(async ({ data }: any) => {
        return { ...data, id: `rev-${Date.now()}` }
      }),
    },
    memoryAccessLog: {
      create: vi.fn(async ({ data }: any) => {
        const entry = { ...data, id: `mal-${Date.now()}` }
        memoryAccessLogStore.push(entry)
        return entry
      }),
    },
    auditLog: {
      create: vi.fn(),
    },
    $transaction: vi.fn(async (cb: any) => cb(mockPrisma)),
  }
  return { prisma: mockPrisma }
})

vi.mock('@/lib/server/audit', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

// mock openclaw-adapter emitEvent
vi.mock('@orrix/agent-os/adapter', () => ({
  emitEvent: vi.fn(),
}))

// ============================================================
// 测试
// ============================================================

describe('[绿测试] Memory 修复后契约一致性验证', () => {
  const workspaceId = 'ws-memory-red'

  beforeEach(() => {
    vi.clearAllMocks()
    memoryStore.clear()
    memoryAccessLogStore.length = 0
  })

  // ------------------------------------------------------------
  // 修复点1：searchMemory 调用后 recordAccess 被调用（callsite 从 0 → 1）
  // ------------------------------------------------------------
  it('修复点1: searchMemory 调用后 MemoryAccessLog 被写入', async () => {
    const { MemoryService } = await import('../memory-service')
    const { prisma } = await import('@/lib/prisma')

    // 预置一条记忆
    await MemoryService.createMemory(
      workspaceId,
      {
        type: 'long',
        content: '询盘分析需要关注客户画像',
        summary: '询盘分析要点',
      },
      'test-actor'
    )

    // 执行检索
    await MemoryService.searchMemory(workspaceId, '询盘分析')

    // 绿断言：memoryAccessLog.create 应被调用
    expect(prisma.memoryAccessLog.create).toHaveBeenCalled()
  })

  // ------------------------------------------------------------
  // 修复点2：searchMemory 支持相关性权重排序（Feature flag 控制）
  // ------------------------------------------------------------
  it('修复点2: MEMORY_USE_RELEVANCE_RANK=true 时 content 匹配排在 summary 匹配前面', async () => {
    const { MemoryService } = await import('../memory-service')

    // 开启权重排序
    process.env.MEMORY_USE_RELEVANCE_RANK = 'true'

    // 预置两条记忆,相关性不同
    // A: content 完全包含 query（高相关,score=2）
    await MemoryService.createMemory(
      workspaceId,
      {
        type: 'long',
        content: '询盘分析是核心能力',
        summary: '其他内容',
      },
      'test-actor'
    )
    // B: summary 包含 query（中相关,score=1）
    await MemoryService.createMemory(
      workspaceId,
      {
        type: 'long',
        content: '其他内容',
        summary: '询盘分析要点',
      },
      'test-actor'
    )

    const results = await MemoryService.searchMemory(workspaceId, '询盘分析', { topK: 10 })

    // 绿断言：content 匹配(A)应排在 summary 匹配(B)前面
    expect(results.length).toBeGreaterThanOrEqual(2)
    expect(results[0].content.includes('询盘分析')).toBe(true)

    // 清理 Feature flag
    delete process.env.MEMORY_USE_RELEVANCE_RANK
  })

  // ------------------------------------------------------------
  // 修复点3：MemoryRevision 契约在 event-contracts 中存在
  // ------------------------------------------------------------
  it('修复点3: MemoryRevision 契约在 @orrix/agent-os/event-contracts 中存在', async () => {
    // 尝试导入 MemoryRevision 契约
    let contractExists = false
    try {
      const contracts = await import('@orrix/agent-os/event-contracts')
      contractExists = 'MemoryRevisionSchema' in contracts || 'MemoryRevisionCreateInputSchema' in contracts
    } catch {
      contractExists = false
    }

    // 绿断言：MemoryRevision 契约应存在
    expect(contractExists).toBe(true)
  })
})
