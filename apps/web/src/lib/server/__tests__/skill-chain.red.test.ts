/**
 * 绿测试：验证 Skills 调用链修复（子任务3 步骤5）
 *
 * 本测试原为红测试（验证现状缺口），修复后翻转为绿测试（验证修复行为）。
 *
 * 修复后断言：
 * - skill-executor.ts 无 @deprecated 误标记
 * - recordSkillDraftTrigger 写 LearnedSkillDraft 表（不再写 Memory 表）
 * - /api/skill-drafts/[id]/approve|reject 路由存在
 * - Prisma schema 有 LearnedSkillDraft 模型
 *
 * 依据：
 *   - AGENTS.md §4.5.1：skill-executor.ts 承载 L3 selectModel ctx.industryId 生产调用
 *   - AGENTS.md §6.4：审批防线与跨人防御
 *   - AGENTS.md §6.5：approve/reject 必须校验 workspaceId 归属（403 Forbidden）
 *   - AGENTS.md §3.1.1：Capability Registration 必须可装载、可停用、可升级、可回滚
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// ============================================================
// 修复1：skill-executor.ts @deprecated 误标记已删除
// ============================================================

describe('[绿][修复1] skill-executor.ts @deprecated 标记审计', () => {
  const skillExecutorPath = resolve(
    __dirname,
    '../workflow/skill-executor.ts',
  )

  it('should NOT contain @deprecated marker (修复:误标记已删除)', () => {
    const content = readFileSync(skillExecutorPath, 'utf-8')
    // 修复后断言:不再有 @deprecated 误标记
    expect(content).not.toMatch(/@deprecated\s+此文件依赖旧 openclawClient/)
  })

  it('should still import openclawClient (保留:L3 唯一真实路径未迁移)', () => {
    const content = readFileSync(skillExecutorPath, 'utf-8')
    // 保留断言:openclawClient 仍在导入(L3 真实路径,迁移是 P2+ 工作)
    expect(content).toMatch(
      /import\s+\{\s*openclawClient\s*\}\s+from\s+['"]@\/lib\/server\/adapters\/openclaw\/client['"]/,
    )
  })

  it('should call openclawClient.executeTask in production path (保留:L3 唯一真实路径)', () => {
    const content = readFileSync(skillExecutorPath, 'utf-8')
    // 保留断言:openclawClient.executeTask 是 L3 唯一真实执行入口
    expect(content).toMatch(/openclawClient\.executeTask\(envelope\)/)
  })

  it('should contain clarification comment about L3 status (修复:已添加澄清注释)', () => {
    const content = readFileSync(skillExecutorPath, 'utf-8')
    // 修复后断言:包含澄清注释,说明取消 @deprecated 的原因
    expect(content).toMatch(/取消误标记的 @deprecated 状态/)
    expect(content).toMatch(/L3 唯一真实执行路径/)
  })

  it('should have SKILL_AUTOLEARN_ENABLED feature flag integration (修复:自学习触发已接入)', () => {
    const content = readFileSync(skillExecutorPath, 'utf-8')
    // 修复后断言:包含 Feature flag 控制的自学习触发逻辑
    expect(content).toMatch(/SKILL_AUTOLEARN_ENABLED/)
    expect(content).toMatch(/recordSkillDraftTrigger/)
  })
})

// ============================================================
// 修复2：recordSkillDraftTrigger 写 LearnedSkillDraft 表
// ============================================================

const memoryStore = new Map<string, any>()
const learnedSkillDraftStore = new Map<string, any>()

vi.mock('@/lib/prisma', () => {
  const mockPrisma = {
    memory: {
      create: vi.fn(async ({ data, select }: any) => {
        const row = { ...data, id: data.id || `mem-${Date.now()}` }
        memoryStore.set(row.id, row)
        return select?.id ? { id: row.id } : row
      }),
      findMany: vi.fn(async () => []),
    },
    // 修复后:新增 learnedSkillDraft 委托
    learnedSkillDraft: {
      create: vi.fn(async ({ data, select }: any) => {
        const row = { ...data, id: data.id || `cuid-${Date.now()}` }
        learnedSkillDraftStore.set(row.skillDraftId, row)
        return select?.skillDraftId
          ? { skillDraftId: row.skillDraftId, id: row.id }
          : row
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        return learnedSkillDraftStore.get(where.skillDraftId) || null
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = learnedSkillDraftStore.get(where.skillDraftId)
        const updated = { ...existing, ...data }
        learnedSkillDraftStore.set(where.skillDraftId, updated)
        return updated
      }),
    },
    approvalCheckpoint: {
      create: vi.fn(async ({ data }: any) => ({ ...data, checkpointId: data.checkpointId })),
      findUnique: vi.fn(async () => null),
    },
    auditLog: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({})),
    },
  }
  return { prisma: mockPrisma }
})

vi.mock('@/lib/server/audit', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/approval', () => ({
  createApprovalCheckpoint: vi.fn(async (input: any) => ({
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
  })),
  decideApprovalCheckpoint: vi.fn(async (id: string, decision: string) => ({
    checkpointId: id,
    decision,
    decidedAt: new Date(),
  })),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

import { MemoryService } from '../memory-service'

describe('[绿][修复2] recordSkillDraftTrigger 数据归属审计', () => {
  beforeEach(() => {
    memoryStore.clear()
    learnedSkillDraftStore.clear()
  })

  it('should write to learnedSkillDraft table (修复:正确归属)', async () => {
    const draftId = await MemoryService.recordSkillDraftTrigger({
      workspaceId: 'ws-test',
      sourceSkillId: 'skill-001',
      trigger: '高频失败 5 次',
      proposedContent: '升级版 SKILL.md 内容',
      rationale: '失败率超过阈值',
      proposedBy: 'agent',
      actor: 'agent-001',
      sourceWorkflowRunId: 'run-001',
    })

    // 修复后断言:返回的是 skillDraftId(前缀 sld-)
    expect(draftId).toMatch(/^sld-/)
    expect(learnedSkillDraftStore.size).toBe(1)

    const record = learnedSkillDraftStore.get(draftId)!
    // 修复后断言:写入了 LearnedSkillDraft 表
    expect(record.sourceSkillId).toBe('skill-001')
    expect(record.draftContent).toBe('升级版 SKILL.md 内容')
    expect(record.status).toBe('pending_review')
    expect(record.sourceWorkflowRunId).toBe('run-001')
    expect(record.proposedBy).toBe('agent')
    expect(record.approvalCheckpointId).toMatch(/^acp-/)
  })

  it('should NOT write to memory table (修复:不再错误归属)', async () => {
    await MemoryService.recordSkillDraftTrigger({
      workspaceId: 'ws-test',
      sourceSkillId: 'skill-001',
      trigger: '置信度不足',
      proposedContent: '内容',
      rationale: '理由',
    })

    // 修复后断言:memory 表没有被写入
    expect(memoryStore.size).toBe(0)
  })
})

// ============================================================
// 修复3：/api/skill-drafts/[id]/approve|reject 路由已存在
// ============================================================

describe('[绿][修复3] SkillDraft 审批 API 路由存在性审计', () => {
  const approveRoutePath = resolve(
    __dirname,
    '../../../app/api/skill-drafts/[id]/approve/route.ts',
  )
  const rejectRoutePath = resolve(
    __dirname,
    '../../../app/api/skill-drafts/[id]/reject/route.ts',
  )

  it('should have /api/skill-drafts/[id]/approve route (修复:审批 API 已新增)', () => {
    let exists = false
    try {
      readFileSync(approveRoutePath, 'utf-8')
      exists = true
    } catch {
      exists = false
    }
    expect(exists).toBe(true)
  })

  it('should have /api/skill-drafts/[id]/reject route (修复:审批 API 已新增)', () => {
    let exists = false
    try {
      readFileSync(rejectRoutePath, 'utf-8')
      exists = true
    } catch {
      exists = false
    }
    expect(exists).toBe(true)
  })

  it('should enforce workspaceId ownership check in approve route (§6.4 403)', () => {
    const content = readFileSync(approveRoutePath, 'utf-8')
    // 修复后断言:approve 路由包含 workspaceId 归属校验
    expect(content).toMatch(/workspaceId !== ctx\.workspaceId/)
    expect(content).toMatch(/403/)
    expect(content).toMatch(/§6\.4|6\.4/)
  })

  it('should enforce workspaceId ownership check in reject route (§6.4 403)', () => {
    const content = readFileSync(rejectRoutePath, 'utf-8')
    // 修复后断言:reject 路由包含 workspaceId 归属校验
    expect(content).toMatch(/workspaceId !== ctx\.workspaceId/)
    expect(content).toMatch(/403/)
    expect(content).toMatch(/§6\.4|6\.4/)
  })

  it('should enforce MEMBER cross-person approval defense (§6.5)', () => {
    const approveContent = readFileSync(approveRoutePath, 'utf-8')
    const rejectContent = readFileSync(rejectRoutePath, 'utf-8')
    // 修复后断言:两个路由都包含 MEMBER 跨人审批防御
    expect(approveContent).toMatch(/MEMBER.*只能审批自己发起/)
    expect(rejectContent).toMatch(/MEMBER.*只能拒绝自己发起/)
  })

  it('should reuse decideApprovalCheckpoint for audit trail', () => {
    const approveContent = readFileSync(approveRoutePath, 'utf-8')
    const rejectContent = readFileSync(rejectRoutePath, 'utf-8')
    // 修复后断言:两个路由都复用 decideApprovalCheckpoint
    expect(approveContent).toMatch(/decideApprovalCheckpoint/)
    expect(rejectContent).toMatch(/decideApprovalCheckpoint/)
  })
})

// ============================================================
// 修复4：Prisma schema 已有 LearnedSkillDraft 模型
// ============================================================

describe('[绿][修复4] Prisma LearnedSkillDraft 模型存在性审计', () => {
  const schemaPath = resolve(__dirname, '../../../../../../prisma/schema.prisma')

  it('should have LearnedSkillDraft model in schema (修复:模型已新增)', () => {
    const content = readFileSync(schemaPath, 'utf-8')
    // 修复后断言:schema 中存在 LearnedSkillDraft 模型定义
    expect(content).toMatch(/^model\s+LearnedSkillDraft\s+\{/m)
  })

  it('should have LearnedSkillDraftStatus enum (修复:状态枚举已新增)', () => {
    const content = readFileSync(schemaPath, 'utf-8')
    expect(content).toMatch(/^enum\s+LearnedSkillDraftStatus\s+\{/m)
    expect(content).toMatch(/pending_review/)
    expect(content).toMatch(/approved/)
    expect(content).toMatch(/rejected/)
  })

  it('should have LearnedSkillDraftProposedBy enum (修复:触发主体枚举已新增)', () => {
    const content = readFileSync(schemaPath, 'utf-8')
    expect(content).toMatch(/^enum\s+LearnedSkillDraftProposedBy\s+\{/m)
    expect(content).toMatch(/user/)
    expect(content).toMatch(/agent/)
    expect(content).toMatch(/system/)
  })

  it('should have required fields in LearnedSkillDraft model', () => {
    const content = readFileSync(schemaPath, 'utf-8')
    // 修复后断言:模型包含必要的字段
    expect(content).toMatch(/skillDraftId\s+String\s+@unique/)
    expect(content).toMatch(/sourceWorkflowRunId\s+String\?/)
    expect(content).toMatch(/sourceSkillId\s+String/)
    expect(content).toMatch(/draftContent\s+String\s+@db\.Text/)
    expect(content).toMatch(/approvalCheckpointId\s+String\?/)
  })
})
