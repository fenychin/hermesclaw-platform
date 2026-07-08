import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createAuditEntry,
  updateAuditEntry,
} from '@/lib/server/audit'
import { executeWorkflowRun } from '@/lib/server/workflow/runtime-engine'
import { logger } from '@/lib/logger'
import {
  dispatchWorkflowRunExecution,
  WorkflowRunNotFoundError,
  WorkflowRunOwnershipError,
  WorkflowRunApprovalPendingError,
} from '../../workflow-execute-service'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    workflowRun: {
      findUnique: vi.fn(),
    },
    approvalCheckpoint: {
      findFirst: vi.fn(),
    },
  },
}))

vi.mock('@/lib/server/audit', () => ({
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
}))

vi.mock('@/lib/server/workflow/runtime-engine', () => ({
  executeWorkflowRun: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}))

const makeRun = (overrides: any = {}) => ({
  id: 'db-run-id',
  runId: 'run-abc',
  workspaceId: 'ws-1',
  workflowId: 'wf-1',
  status: 'running',
  inputContext: { taskId: 'task-001' },
  envelopeSnapshot: null,
  ...overrides,
})

describe('workflow-execute-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(createAuditEntry).mockResolvedValue({
      auditId: 'audit-001',
      ok: true,
    })
    vi.mocked(executeWorkflowRun).mockResolvedValue({ runId: 'run-abc' })
  })

  it('WorkflowRun 不存在时抛出 404', async () => {
    vi.mocked(prisma.workflowRun.findUnique).mockResolvedValue(null)

    await expect(
      dispatchWorkflowRunExecution({
        runId: 'run-abc',
        workspaceId: 'ws-1',
        actor: 'user@example.com',
      }),
    ).rejects.toBeInstanceOf(WorkflowRunNotFoundError)

    expect(createAuditEntry).not.toHaveBeenCalled()
    expect(executeWorkflowRun).not.toHaveBeenCalled()
  })

  it('非当前 workspace 的 run 抛出 403 归属错误', async () => {
    vi.mocked(prisma.workflowRun.findUnique).mockResolvedValue(
      makeRun({ workspaceId: 'ws-2' }),
    )

    await expect(
      dispatchWorkflowRunExecution({
        runId: 'run-abc',
        workspaceId: 'ws-1',
        actor: 'user@example.com',
      }),
    ).rejects.toBeInstanceOf(WorkflowRunOwnershipError)

    expect(createAuditEntry).not.toHaveBeenCalled()
    expect(executeWorkflowRun).not.toHaveBeenCalled()
  })

  it('存在 pending ApprovalCheckpoint 时抛出 403 审批拦截', async () => {
    vi.mocked(prisma.workflowRun.findUnique).mockResolvedValue(makeRun())
    vi.mocked(prisma.approvalCheckpoint.findFirst).mockResolvedValue({
      checkpointId: 'acp-001',
    } as any)

    await expect(
      dispatchWorkflowRunExecution({
        runId: 'run-abc',
        workspaceId: 'ws-1',
        actor: 'user@example.com',
      }),
    ).rejects.toBeInstanceOf(WorkflowRunApprovalPendingError)

    expect(createAuditEntry).not.toHaveBeenCalled()
    expect(executeWorkflowRun).not.toHaveBeenCalled()
  })

  it('治理校验通过后创建 task.dispatch 预审计并触发执行', async () => {
    vi.mocked(prisma.workflowRun.findUnique).mockResolvedValue(makeRun())
    vi.mocked(prisma.approvalCheckpoint.findFirst).mockResolvedValue(null)

    const result = await dispatchWorkflowRunExecution({
      runId: 'run-abc',
      workspaceId: 'ws-1',
      actor: 'user@example.com',
    })

    expect(result.runId).toBe('run-abc')
    expect(result.auditId).toBe('audit-001')
    expect(createAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: 'user@example.com',
        action: 'task.dispatch',
        targetType: 'workflow_run',
        targetId: 'run-abc',
        workspaceId: 'ws-1',
        workflowRunId: 'run-abc',
        contextSnapshot: expect.objectContaining({
          workflowId: 'wf-1',
          taskId: 'task-001',
        }),
      }),
    )
    expect(executeWorkflowRun).toHaveBeenCalledWith(
      'run-abc',
      'ws-1',
      undefined,
    )
  })

  it('executeWorkflowRun 失败时更新审计为 failed 并记录 error 日志', async () => {
    vi.mocked(prisma.workflowRun.findUnique).mockResolvedValue(makeRun())
    vi.mocked(prisma.approvalCheckpoint.findFirst).mockResolvedValue(null)
    vi.mocked(executeWorkflowRun).mockRejectedValue(new Error('engine crash'))

    const result = await dispatchWorkflowRunExecution({
      runId: 'run-abc',
      workspaceId: 'ws-1',
      actor: 'user@example.com',
    })

    expect(result.runId).toBe('run-abc')

    // 让 executeWorkflowRun 的 .catch 微任务有机会执行
    await new Promise((r) => setTimeout(r, 10))

    expect(logger.error).toHaveBeenCalledWith(
      '[workflow-execute-service] WorkflowRun 执行失败',
      expect.objectContaining({
        runId: 'run-abc',
        workspaceId: 'ws-1',
        error: 'engine crash',
      }),
    )
    expect(updateAuditEntry).toHaveBeenCalledWith({
      auditId: 'audit-001',
      status: 'failed',
      detail: '执行失败: engine crash',
    })
  })
})
