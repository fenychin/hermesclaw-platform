/**
 * deliverable-workflow-bootstrap.unit.test.ts
 *
 * v5 单元测试（P0-1 / D1）：
 *   覆盖三段式审计事务边界、rollback 语义、失败审计单职责。
 *   不依赖真实 PostgreSQL；使用 mock adapter 模拟事务边界。
 *
 * 用例对照（D1）：
 *   1. 成功首次 bootstrap：started 在事务外；created x2 / completed 在事务内
 *   2. 成功幂等 bootstrap：started 在事务外；verified x2 / completed 在事务内
 *   3. 第二个 Workflow semantic conflict：
 *        - started 已持久化（事务外）
 *        - 主 transaction rollback
 *        - created / verified / completed 均不持久化
 *        - failed 在事务外持久化
 *   4. insert Workflow 失败：
 *        - started -> failed
 *        - 主 transaction rollback
 *   5. Workspace missing：
 *        - 无任何 insertAuditLog
 *        - 无 beginTransaction
 *        - 抛 bootstrap_workspace_missing
 *   6. failed audit 自身写入失败：
 *        - 保留原始 bootstrap 异常
 *        - 输出 audit_failure_write_failed 结构化日志
 *   7. asserted lock order：search.workflow.v1、research.workflow.v1 按字典序
 *   8. 全部八字段冲突检测
 *   9. 源码禁止 ON CONFLICT DO UPDATE
 */

import { describe, test, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  runBootstrap,
  validateConfig,
  buildExpectedFields,
  diffWorkflow,
  assertWorkflowMatches,
  buildAuditInput,
  redactErrorMessage,
  CONTROLLED_FIELDS,
  type BootstrapDbAdapter,
  type BootstrapTxAdapter,
  type BootstrapConfig,
  type WorkflowRecord,
  type WorkflowSpec,
  type ExpectedWorkflowFields,
  type AuditInput,
  type StructuredLogger,
} from '../src/lib/deliverable-workflow-bootstrap'

// ── 辅助工具 ──

const CONFIG_PATH = join(__dirname, '..', 'config', 'deliverable-workflows.config.json')

function loadConfig(): BootstrapConfig {
  const raw = readFileSync(CONFIG_PATH, 'utf-8')
  const config = JSON.parse(raw)
  validateConfig(config)
  return config
}

/** 收集所有 logger 调用，便于断言 audit_failure_write_failed 等事件 */
class CapturingLogger implements StructuredLogger {
  public events: Array<{ level: string; event: string; fields?: Record<string, unknown> }> = []

  info(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'info', event, fields })
  }
  warn(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'warn', event, fields })
  }
  error(event: string, fields?: Record<string, unknown>): void {
    this.events.push({ level: 'error', event, fields })
  }

  hasEvent(event: string): boolean {
    return this.events.some((e) => e.event === event)
  }
}

/**
 * 事务内 adapter —— 模拟 PostgreSQL 事务语义。
 *
 * 关键设计：
 *   - 所有 tx.insertAuditLog / tx.insertWorkflow 写入 pending 缓冲区
 *   - 当 commit() 调用时，缓冲区内容才持久化到外层 adapter
 *   - 当 rollback() 调用时，缓冲区被丢弃（不持久化）
 *   - acquireAdvisoryLocks / findWorkflowForUpdate 不写缓冲区
 */
class MockTxAdapter implements BootstrapTxAdapter {
  public acquiredLocks: string[] = []
  public findCalls: string[] = []
  public insertWorkflowCalls: Array<{ spec: WorkflowSpec; expected: ExpectedWorkflowFields }> = []
  public pendingAuditLogs: AuditInput[] = []
  public committedAuditLogs: AuditInput[] = []
  public existingWorkflows: Map<string, WorkflowRecord> = new Map()
  public lockCallOrder: string[] = []
  /** 控制 insertWorkflow 是否抛错（用于用例 4） */
  public insertWorkflowShouldFail = false
  /** 控制第 N 个 workflow（1-based）触发 semantic conflict（用于用例 3） */
  public conflictOnWorkflowIndex: number | null = null

  async acquireAdvisoryLocks(lockKeys: readonly string[]): Promise<void> {
    this.acquiredLocks = [...lockKeys]
    this.lockCallOrder.push('acquireAdvisoryLocks')
  }

  async findWorkflowForUpdate(workflowId: string): Promise<WorkflowRecord | null> {
    this.lockCallOrder.push(`findWorkflowForUpdate:${workflowId}`)
    this.findCalls.push(workflowId)
    const existing = this.existingWorkflows.get(workflowId) ?? null

    // 用例 3：在指定 workflow index 上返回一个字段冲突的 actual
    if (this.conflictOnWorkflowIndex !== null) {
      const idx = this.findCalls.length // 1-based
      if (idx === this.conflictOnWorkflowIndex && existing) {
        // 返回一个 name 不一致的 actual
        return { ...existing, name: `MISMATCHED:${existing.name}` }
      }
    }
    return existing
  }

  async insertWorkflow(spec: WorkflowSpec, expected: ExpectedWorkflowFields): Promise<void> {
    this.lockCallOrder.push(`insertWorkflow:${spec.id}`)
    if (this.insertWorkflowShouldFail) {
      throw new Error('mock_insert_workflow_failed')
    }
    this.insertWorkflowCalls.push({ spec, expected })
    // 模拟 DB 写入（但仍在 pending 缓冲区，commit 前不持久化）
    this.existingWorkflows.set(spec.id, {
      id: expected.id,
      workspaceId: expected.workspaceId,
      name: expected.name,
      description: expected.description,
      status: expected.status,
      nodes: expected.nodes,
      edges: expected.edges,
      industryId: expected.industryId,
      templateId: expected.templateId,
    })
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    this.lockCallOrder.push(`tx.insertAuditLog:${input.action}`)
    this.pendingAuditLogs.push(input)
  }

  /** commit：将 pending 缓冲区持久化到外层 adapter */
  commit(): void {
    this.committedAuditLogs.push(...this.pendingAuditLogs)
    this.pendingAuditLogs = []
  }

  /** rollback：丢弃 pending 缓冲区 */
  rollback(): void {
    this.pendingAuditLogs = []
  }
}

/**
 * 外层 adapter —— 模拟事务边界。
 *
 * 关键设计：
 *   - adapter.insertAuditLog 直接写入 dbAuditLogs（持久化，模拟事务外写入）
 *   - beginTransaction(fn)：调用 fn(tx)，成功时 tx.commit()，失败时 tx.rollback() 后 rethrow
 *   - workspaceExists 可控
 *   - 可注入 adapter.insertAuditLog 失败（用于用例 6）
 */
class MockDbAdapter implements BootstrapDbAdapter {
  public tx: MockTxAdapter
  public workspaceExistsResult = true
  public beginTransactionCalled = false
  public beginTransactionCallOrder: string[] = []
  public dbAuditLogs: AuditInput[] = []
  /** 控制 adapter.insertAuditLog 是否抛错（用于用例 6：failed audit 写入失败） */
  public outerAuditLogShouldFail = false
  /** 仅在写入 failed audit 时抛错（精确控制用例 6） */
  public failOnOuterFailedAudit = false

  constructor(tx: MockTxAdapter) {
    this.tx = tx
  }

  async workspaceExists(workspaceId: string): Promise<boolean> {
    this.beginTransactionCallOrder.push(`workspaceExists:${workspaceId}`)
    return this.workspaceExistsResult
  }

  async beginTransaction<T>(fn: (tx: BootstrapTxAdapter) => Promise<T>): Promise<T> {
    this.beginTransactionCalled = true
    this.beginTransactionCallOrder.push('beginTransaction:start')
    try {
      const result = await fn(this.tx)
      this.tx.commit()
      this.beginTransactionCallOrder.push('beginTransaction:commit')
      return result
    } catch (error) {
      this.tx.rollback()
      this.beginTransactionCallOrder.push('beginTransaction:rollback')
      throw error
    }
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    if (this.failOnOuterFailedAudit && input.action === 'workflow.seed.failed') {
      throw new Error('mock_outer_failed_audit_write_failed')
    }
    if (this.outerAuditLogShouldFail) {
      throw new Error('mock_outer_audit_log_write_failed')
    }
    this.dbAuditLogs.push(input)
  }
}

// ── 测试用例 ──

describe('deliverable-workflow-bootstrap unit (v5 P0-1)', () => {
  let config: BootstrapConfig

  beforeEach(() => {
    config = loadConfig()
  })

  // 用例 1: 成功首次 bootstrap
  test('1. 成功首次 bootstrap：started 事务外；created x2 / completed 事务内', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()
    const traceId = 'trace-first-001'

    // DB 为空（两个 workflow 都不存在）
    const result = await runBootstrap(adapter, config, traceId, logger)

    // outcomes
    expect(result.outcomes).toHaveLength(2)
    expect(result.outcomes.every((o) => o.result === 'created')).toBe(true)

    // 事务外 dbAuditLogs 只有 started（pending 状态）
    expect(adapter.dbAuditLogs).toHaveLength(1)
    expect(adapter.dbAuditLogs[0].action).toBe(config.auditActions.started)
    expect(adapter.dbAuditLogs[0].status).toBe('pending')

    // 事务内 committedAuditLogs 包含 created x2 + completed（共 3 条）
    expect(tx.committedAuditLogs).toHaveLength(3)
    const txActions = tx.committedAuditLogs.map((a) => a.action)
    expect(txActions).toEqual([
      config.auditActions.created,
      config.auditActions.created,
      config.auditActions.completed,
    ])
    // completed 状态为 success
    expect(tx.committedAuditLogs[2].status).toBe('success')

    // contextSnapshot 全部为 null
    expect(adapter.dbAuditLogs.every((a) => a.contextSnapshot === null)).toBe(true)
    expect(tx.committedAuditLogs.every((a) => a.contextSnapshot === null)).toBe(true)

    // v5 P0-4：治理字段显式写入，不依赖 schema default
    expect(adapter.dbAuditLogs.every((a) => a.automationLevel === null)).toBe(true)
    expect(adapter.dbAuditLogs.every((a) => a.triggeredBy === 'system')).toBe(true)
    expect(tx.committedAuditLogs.every((a) => a.automationLevel === null)).toBe(true)
    expect(tx.committedAuditLogs.every((a) => a.triggeredBy === 'system')).toBe(true)

    // pendingAuditLogs 已清空（commit 后）
    expect(tx.pendingAuditLogs).toHaveLength(0)

    // 事务正常 commit（无 rollback）
    expect(adapter.beginTransactionCallOrder).toContain('beginTransaction:commit')
    expect(adapter.beginTransactionCallOrder).not.toContain('beginTransaction:rollback')
  })

  // 用例 2: 成功幂等 bootstrap
  test('2. 成功幂等 bootstrap：started 事务外；verified x2 / completed 事务内', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()
    const traceId = 'trace-idem-001'

    // 预置两个完全一致的 Workflow 行
    for (const spec of config.workflows) {
      const expected = buildExpectedFields(spec, config)
      tx.existingWorkflows.set(spec.id, { ...expected, id: expected.id })
    }

    const result = await runBootstrap(adapter, config, traceId, logger)

    expect(result.outcomes).toHaveLength(2)
    expect(result.outcomes.every((o) => o.result === 'verified')).toBe(true)
    expect(tx.insertWorkflowCalls).toHaveLength(0) // 不调用 insertWorkflow

    // 事务外只有 started
    expect(adapter.dbAuditLogs).toHaveLength(1)
    expect(adapter.dbAuditLogs[0].action).toBe(config.auditActions.started)

    // 事务内：verified x2 + completed（共 3 条）
    expect(tx.committedAuditLogs).toHaveLength(3)
    const txActions = tx.committedAuditLogs.map((a) => a.action)
    expect(txActions).toEqual([
      config.auditActions.verified,
      config.auditActions.verified,
      config.auditActions.completed,
    ])

    // 事务正常 commit
    expect(adapter.beginTransactionCallOrder).toContain('beginTransaction:commit')
  })

  // 用例 3: 第二个 Workflow semantic conflict
  test('3. 第二个 Workflow semantic conflict：started 持久化；主事务 rollback；created/verified/completed 不持久化；failed 事务外持久化', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()
    const traceId = 'trace-conflict-001'

    // 预置：第一个 workflow 不存在（会被 created），第二个 workflow 已存在但字段冲突
    // 但为了精确控制「第二个」触发 conflict，使用 conflictOnWorkflowIndex
    const firstSpec = config.workflows[0]
    const secondSpec = config.workflows[1]
    const secondExpected = buildExpectedFields(secondSpec, config)
    tx.existingWorkflows.set(secondSpec.id, { ...secondExpected, id: secondExpected.id })
    tx.conflictOnWorkflowIndex = 2 // 第二个 findWorkflowForUpdate 返回 name 冲突的 actual

    await expect(
      runBootstrap(adapter, config, traceId, logger),
    ).rejects.toThrowError(/workflow_semantic_conflict/)

    // 事务外 dbAuditLogs：started（事务外写入）+ failed（事务外写入）
    expect(adapter.dbAuditLogs).toHaveLength(2)
    expect(adapter.dbAuditLogs[0].action).toBe(config.auditActions.started)
    expect(adapter.dbAuditLogs[0].status).toBe('pending')
    expect(adapter.dbAuditLogs[1].action).toBe(config.auditActions.failed)
    expect(adapter.dbAuditLogs[1].status).toBe('failed')
    expect(adapter.dbAuditLogs[1].riskLevel).toBe('high')

    // 事务内 committedAuditLogs 应为空（rollback 后 pending 被丢弃）
    expect(tx.committedAuditLogs).toHaveLength(0)
    // pendingAuditLogs 也应为空（rollback 清空）
    expect(tx.pendingAuditLogs).toHaveLength(0)

    // 事务被 rollback
    expect(adapter.beginTransactionCallOrder).toContain('beginTransaction:rollback')
    expect(adapter.beginTransactionCallOrder).not.toContain('beginTransaction:commit')

    // failed audit 的 detail 包含 errorCode（已脱敏）
    expect(adapter.dbAuditLogs[1].detail).toContain('errorCode=')
  })

  // 用例 4: insert Workflow 失败
  test('4. insert Workflow 失败：started -> failed；主事务 rollback', async () => {
    const tx = new MockTxAdapter()
    tx.insertWorkflowShouldFail = true
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()
    const traceId = 'trace-insert-fail-001'

    await expect(
      runBootstrap(adapter, config, traceId, logger),
    ).rejects.toThrowError(/mock_insert_workflow_failed/)

    // 事务外：started + failed
    expect(adapter.dbAuditLogs).toHaveLength(2)
    expect(adapter.dbAuditLogs[0].action).toBe(config.auditActions.started)
    expect(adapter.dbAuditLogs[1].action).toBe(config.auditActions.failed)
    expect(adapter.dbAuditLogs[1].status).toBe('failed')

    // 事务内：rollback 后无任何持久化
    expect(tx.committedAuditLogs).toHaveLength(0)
    expect(tx.pendingAuditLogs).toHaveLength(0)

    // 事务被 rollback
    expect(adapter.beginTransactionCallOrder).toContain('beginTransaction:rollback')
  })

  // 用例 5: Workspace missing
  test('5. Workspace missing：无任何 insertAuditLog；无 beginTransaction；抛 bootstrap_workspace_missing', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    adapter.workspaceExistsResult = false
    const logger = new CapturingLogger()
    const traceId = 'trace-ws-missing-001'

    await expect(
      runBootstrap(adapter, config, traceId, logger),
    ).rejects.toThrowError(/bootstrap_workspace_missing/)

    // 无任何 DB audit（事务外 dbAuditLogs 为空）
    expect(adapter.dbAuditLogs).toHaveLength(0)
    // 事务内也未被调用
    expect(tx.committedAuditLogs).toHaveLength(0)
    expect(tx.pendingAuditLogs).toHaveLength(0)

    // 未进入事务
    expect(adapter.beginTransactionCalled).toBe(false)

    // 结构化日志输出 bootstrap_workspace_missing
    expect(logger.hasEvent('bootstrap_workspace_missing')).toBe(true)
    const wsMissingEvent = logger.events.find((e) => e.event === 'bootstrap_workspace_missing')
    expect(wsMissingEvent?.fields?.dbAuditWritten).toBe(false)
  })

  // 用例 6: failed audit 自身写入失败
  test('6. failed audit 写入失败：保留原始 bootstrap 异常；输出 audit_failure_write_failed', async () => {
    const tx = new MockTxAdapter()
    tx.insertWorkflowShouldFail = true // 触发主事务失败
    const adapter = new MockDbAdapter(tx)
    adapter.failOnOuterFailedAudit = true // failed audit 写入也失败
    const logger = new CapturingLogger()
    const traceId = 'trace-audit-fail-001'

    // 应抛出原始的 bootstrap 异常（mock_insert_workflow_failed），而非 audit 写入失败异常
    await expect(
      runBootstrap(adapter, config, traceId, logger),
    ).rejects.toThrowError(/mock_insert_workflow_failed/)

    // 事务外 dbAuditLogs 只有 started（failed audit 写入失败，未持久化）
    expect(adapter.dbAuditLogs).toHaveLength(1)
    expect(adapter.dbAuditLogs[0].action).toBe(config.auditActions.started)

    // 输出 audit_failure_write_failed 结构化日志
    expect(logger.hasEvent('audit_failure_write_failed')).toBe(true)
    const auditFailEvent = logger.events.find((e) => e.event === 'audit_failure_write_failed')
    expect(auditFailEvent?.fields?.originalError).toBeDefined()
    expect(auditFailEvent?.fields?.auditError).toBeDefined()
    // 原始错误和 audit 错误都应被脱敏
    expect(typeof auditFailEvent?.fields?.originalError).toBe('string')
    expect(typeof auditFailEvent?.fields?.auditError).toBe('string')
  })

  // 用例 7: asserted lock order
  test('7. advisory lock 按 workflow ID 字典序获取', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()

    await runBootstrap(adapter, config, 'trace-lock-001', logger)

    // config.workflows 顺序：search.workflow.v1, research.workflow.v1
    // 字典序：research.workflow.v1 < search.workflow.v1
    const expectedLockOrder = ['research.workflow.v1', 'search.workflow.v1']
    expect(tx.acquiredLocks).toEqual(expectedLockOrder)

    // lockCallOrder 的第一个应为 acquireAdvisoryLocks
    expect(tx.lockCallOrder[0]).toBe('acquireAdvisoryLocks')

    // 在 acquireAdvisoryLocks 之后才出现 findWorkflowForUpdate
    const lockIdx = tx.lockCallOrder.indexOf('acquireAdvisoryLocks')
    const firstFindIdx = tx.lockCallOrder.findIndex((c) => c.startsWith('findWorkflowForUpdate:'))
    expect(firstFindIdx).toBeGreaterThan(lockIdx)
  })

  // 用例 8: 全部八字段冲突检测
  test('8. 八字受控字段任一不一致均抛 workflow_semantic_conflict', () => {
    const spec: WorkflowSpec = config.workflows[0]
    const expected = buildExpectedFields(spec, config)

    // 遍历每个受控字段，构造一个不一致的 actual
    for (const field of CONTROLLED_FIELDS) {
      const actual: WorkflowRecord = {
        ...expected,
        id: expected.id,
      }
      // 修改当前字段为不一致值
      if (field === 'industryId' || field === 'templateId') {
        ;(actual as any)[field] = 'should-be-null'
      } else if (field === 'nodes' || field === 'edges') {
        ;(actual as any)[field] = '[{"id":"non-empty"}]'
      } else if (field === 'status') {
        ;(actual as any)[field] = 'archived'
      } else {
        ;(actual as any)[field] = `mismatched-${field}`
      }

      expect(() => assertWorkflowMatches(actual, expected, spec.id)).toThrowError(
        /workflow_semantic_conflict/,
      )
    }

    // 完全一致时不抛
    const matchingActual: WorkflowRecord = { ...expected, id: expected.id }
    expect(() => assertWorkflowMatches(matchingActual, expected, spec.id)).not.toThrow()

    // 确认受控字段恰好 8 个
    expect(CONTROLLED_FIELDS).toHaveLength(8)
    expect(CONTROLLED_FIELDS).toEqual([
      'workspaceId',
      'name',
      'description',
      'status',
      'nodes',
      'edges',
      'industryId',
      'templateId',
    ])
  })

  // 用例 9: 源码禁止 ON CONFLICT DO UPDATE
  test('9. 源码禁止 ON CONFLICT DO UPDATE', () => {
    const srcPath = join(__dirname, '..', 'src', 'lib', 'deliverable-workflow-bootstrap.ts')
    const source = readFileSync(srcPath, 'utf-8')

    // 剥离注释后再检查
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
      .replace(/\/\/.*$/gm, '') // 行注释

    expect(codeOnly).not.toMatch(/ON\s+CONFLICT\s+DO\s+UPDATE/i)
  })

  // 补充：redactErrorMessage 移除 DATABASE_URL 连接串
  test('补充. redactErrorMessage 移除 DATABASE_URL 连接串与 token', () => {
    const msg = '连接失败: postgresql://user:pass@host:5432/hermesclaw token=abc123 authorization=Bearer xyz'
    const redacted = redactErrorMessage(msg)

    expect(redacted).not.toContain('postgresql://user:pass@host:5432/hermesclaw')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('Bearer xyz')
    expect(redacted).toContain('[REDACTED_DB_URL]')
    expect(redacted).toContain('token=[REDACTED]')
    expect(redacted).toContain('authorization=[REDACTED]')
  })

  // 补充：validateConfig 拒绝无效配置
  test('补充. validateConfig 拒绝空 workflows 数组', () => {
    const invalidConfig = { ...config, workflows: [] }
    expect(() => validateConfig(invalidConfig)).toThrowError(/workflows 为空/)
  })

  test('补充. validateConfig 拒绝缺失 auditActions', () => {
    const invalidConfig = { ...config, auditActions: {} }
    expect(() => validateConfig(invalidConfig)).toThrowError(/auditActions/)
  })

  // v5 P0-4 补充：insertWorkflow 必须使用 spec.id，不得读取 expected.id
  test('补充. insertWorkflow 使用 spec.id（系统级 Workflow 契约 ID）', async () => {
    const tx = new MockTxAdapter()
    const adapter = new MockDbAdapter(tx)
    const logger = new CapturingLogger()
    const traceId = 'trace-spec-id-001'

    await runBootstrap(adapter, config, traceId, logger)

    // 验证 insertWorkflowCalls 中每条调用的 spec.id 等于预期系统 ID
    expect(tx.insertWorkflowCalls).toHaveLength(2)
    const insertedIds = tx.insertWorkflowCalls.map((c) => c.spec.id)
    expect(insertedIds).toContain('search.workflow.v1')
    expect(insertedIds).toContain('research.workflow.v1')

    // 验证 spec.id 与 expected.id 一致（因为 buildExpectedFields 用 spec.id 设置 expected.id）
    for (const call of tx.insertWorkflowCalls) {
      expect(call.spec.id).toBe(call.expected.id)
    }
  })

  // v5 P0-4 补充：buildAuditInput 返回的治理字段显式写入
  test('补充. buildAuditInput 显式返回 automationLevel=null, triggeredBy=system', () => {
    for (const phase of ['started', 'created', 'verified', 'completed', 'failed'] as const) {
      const input = buildAuditInput(phase, null, config, 'trace-gov-001')
      expect(input.contextSnapshot).toBeNull()
      expect(input.automationLevel).toBeNull()
      expect(input.triggeredBy).toBe('system')
    }
  })
})
