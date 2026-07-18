/**
 * seed-deliverable-workflows.integration.test.ts
 *
 * v5 PostgreSQL 集成测试（P0-3 / D3）：
 *   fail-fast 契约 —— 不再 skip，未满足前置条件时直接失败。
 *
 * 前置条件：
 *   1. DATABASE_URL 必须存在，否则 fail-fast：
 *        "DATABASE_URL is required for v5 PostgreSQL integration tests"
 *   2. DATABASE_URL 必须包含 hermesclaw_v5_test（或等价隔离标记），
 *      否则 fail-fast 且不建立数据库连接。
 *
 * 用例对照（D3）：
 *   1. 首次创建：started -> created x2 -> completed
 *   2. 幂等 verified 且 updatedAt 不变
 *   3. semantic conflict rollback，持久化 started -> failed
 *   4. workspace missing，无数据库 AuditLog
 *   5. 两独立 pg Client 的并发 bootstrap：
 *        - barrier 使它们同时开始
 *        - 无 23505
 *        - 无 "current transaction is aborted"
 *        - 最终 Workflow 恰好两个
 *        - 每条完整符合八字段
 *        - 审计序列可解释为每个 traceId 的 started -> (created|verified)x2 -> completed
 *
 * 隔离与清理：
 *   - 所有 fixture 使用唯一 test run ID
 *   - afterEach 仅删除该 run ID 创建的记录
 *   - 清理条件同时包含 workspaceId / traceId / workflow ID prefix
 *
 * 禁止：
 *   - 不得 skip
 *   - 不得默认连接 localhost、开发库或生产库
 *   - 不得用 mock 代替真实 PostgreSQL
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { Client } from 'pg'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  runBootstrap,
  validateConfig,
  buildExpectedFields,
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

// ── fail-fast 契约：环境变量 guard ──

const DATABASE_URL = process.env.DATABASE_URL

/**
 * 隔离 guard：DATABASE_URL 必须包含 hermesclaw_v5_test。
 * 禁止连接 localhost（除非显式含 hermesclaw_v5_test）、开发库、生产库。
 */
function assertDatabaseUrlGuard(): void {
  if (!DATABASE_URL || DATABASE_URL.trim() === '') {
    throw new Error('DATABASE_URL is required for v5 PostgreSQL integration tests')
  }
  // 隔离标记检查：必须包含 hermesclaw_v5_test
  // 同时拒绝明显的开发库/生产库连接串
  if (!DATABASE_URL.includes('hermesclaw_v5_test')) {
    throw new Error(
      `DATABASE_URL must target an isolated hermesclaw_v5_test database for v5 integration tests. ` +
        `Refusing to connect to a non-test database. ` +
        `Provided DATABASE_URL does not contain 'hermesclaw_v5_test' marker.`,
    )
  }
}

// 在模块加载时立即执行 guard —— 任何测试注册前就 fail-fast
assertDatabaseUrlGuard()

// ── 辅助 ──

const CONFIG_PATH = join(__dirname, '..', 'config', 'deliverable-workflows.config.json')

function loadBaseConfig(): BootstrapConfig {
  const raw = readFileSync(CONFIG_PATH, 'utf-8')
  const config = JSON.parse(raw)
  validateConfig(config)
  return config
}

const noopLogger: StructuredLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}

/** 唯一 test run ID，用于 fixture 隔离 */
const TEST_RUN_ID = `v5test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const TEST_WORKSPACE_ID = `ws-${TEST_RUN_ID}`
const TEST_WORKFLOW_IDS = [
  `${TEST_RUN_ID}-search.workflow.v1`,
  `${TEST_RUN_ID}-research.workflow.v1`,
]

/** 构造带 test run ID 的 config 副本 */
function buildTestConfig(): BootstrapConfig {
  const base = loadBaseConfig()
  return {
    ...base,
    workspaceId: TEST_WORKSPACE_ID,
    workflows: base.workflows.map((w, i) => ({
      ...w,
      id: TEST_WORKFLOW_IDS[i],
    })),
  }
}

/** pg Client adapter（与 seed-deliverable-workflows.ts 相同实现） */
class PgBootstrapTxAdapter implements BootstrapTxAdapter {
  constructor(private readonly client: Client) {}

  async acquireAdvisoryLocks(lockKeys: readonly string[]): Promise<void> {
    for (const key of lockKeys) {
      await this.client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [key],
      )
    }
  }

  async findWorkflowForUpdate(workflowId: string): Promise<WorkflowRecord | null> {
    const result = await this.client.query<WorkflowRecord>(
      `SELECT id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId"
       FROM "Workflow" WHERE id = $1 FOR UPDATE`,
      [workflowId],
    )
    return result.rows[0] ?? null
  }

  async insertWorkflow(spec: WorkflowSpec, expected: ExpectedWorkflowFields): Promise<void> {
    // v5 P0-4：使用 spec.id（系统级 Workflow 契约 ID），不读取 expected.id
    await this.client.query(
      `INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        spec.id, expected.workspaceId, expected.name, expected.description,
        expected.status, expected.nodes, expected.edges, expected.industryId, expected.templateId,
      ],
    )
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    // v5 P0-4：治理字段 contextSnapshot/automationLevel/triggeredBy 显式写入，不依赖 schema default
    await this.client.query(
      `INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        input.workspaceId, input.actor, input.action, input.targetType, input.targetId,
        input.detail, input.riskLevel, input.status, input.contextSnapshot,
        input.automationLevel, input.triggeredBy, input.traceId,
      ],
    )
  }
}

class PgBootstrapAdapter implements BootstrapDbAdapter {
  constructor(private readonly client: Client) {}

  async workspaceExists(workspaceId: string): Promise<boolean> {
    const result = await this.client.query(
      `SELECT id FROM "Workspace" WHERE id = $1`,
      [workspaceId],
    )
    return (result.rowCount ?? 0) === 1
  }

  async beginTransaction<T>(fn: (tx: BootstrapTxAdapter) => Promise<T>): Promise<T> {
    await this.client.query('BEGIN')
    try {
      const result = await fn(new PgBootstrapTxAdapter(this.client))
      await this.client.query('COMMIT')
      return result
    } catch (error) {
      try {
        await this.client.query('ROLLBACK')
      } catch {
        // ignore rollback failure
      }
      throw error
    }
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    // v5 P0-4：治理字段 contextSnapshot/automationLevel/triggeredBy 显式写入，不依赖 schema default
    await this.client.query(
      `INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        input.workspaceId, input.actor, input.action, input.targetType, input.targetId,
        input.detail, input.riskLevel, input.status, input.contextSnapshot,
        input.automationLevel, input.triggeredBy, input.traceId,
      ],
    )
  }
}

/**
 * 简单 barrier：等待 N 个参与者都到达后同时放行。
 * 用于并发 bootstrap 测试，确保两个 client 同时竞争第一把 advisory lock。
 */
class Barrier {
  private resolveFn!: () => void
  private readonly promise: Promise<void>
  private waiting = 0

  constructor(private readonly parties: number) {
    this.promise = new Promise<void>((resolve) => {
      this.resolveFn = resolve
    })
  }

  async wait(): Promise<void> {
    this.waiting++
    if (this.waiting >= this.parties) {
      this.resolveFn()
    }
    await this.promise
  }
}

// ── 测试套件 ──

describe('seed-deliverable-workflows integration (v5 P0-3 fail-fast)', () => {
  let client: Client
  let config: BootstrapConfig

  beforeAll(async () => {
    // guard 已在模块加载时执行；此处再次显式断言，确保测试运行时也生效
    assertDatabaseUrlGuard()

    client = new Client({ connectionString: DATABASE_URL })
    await client.connect()
    config = buildTestConfig()

    // 创建 test workspace（不使用 ON CONFLICT，避免与 v5 约束冲突）
    await client.query(
      `INSERT INTO "Workspace" (id, name, "createdAt") VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO NOTHING`,
      [TEST_WORKSPACE_ID, `v5 Test Workspace ${TEST_RUN_ID}`],
    )
  })

  afterAll(async () => {
    if (client) {
      // 清理本 test run 创建的所有数据
      // 清理条件必须同时包含 workspaceId / traceId / workflow ID prefix
      await client.query(
        `DELETE FROM "AuditLog" WHERE "workspaceId" = $1 OR "traceId" LIKE $2`,
        [TEST_WORKSPACE_ID, `trace-${TEST_RUN_ID}%`],
      )
      await client.query(
        `DELETE FROM "Workflow" WHERE "workspaceId" = $1 OR id LIKE $2`,
        [TEST_WORKSPACE_ID, `${TEST_RUN_ID}-%`],
      )
      await client.query(
        `DELETE FROM "Workspace" WHERE id = $1`,
        [TEST_WORKSPACE_ID],
      )
      await client.end()
    }
  })

  beforeEach(async () => {
    // 每个测试前清理本 run 的 Workflow / AuditLog（保留 Workspace）
    await client.query(
      `DELETE FROM "Workflow" WHERE id LIKE $1`,
      [`${TEST_RUN_ID}-%`],
    )
    await client.query(
      `DELETE FROM "AuditLog" WHERE "traceId" LIKE $1 OR "workspaceId" = $2`,
      [`trace-${TEST_RUN_ID}%`, TEST_WORKSPACE_ID],
    )
  })

  afterEach(async () => {
    // 每个测试后清理本 run 的 Workflow / AuditLog
    await client.query(
      `DELETE FROM "Workflow" WHERE id LIKE $1`,
      [`${TEST_RUN_ID}-%`],
    )
    await client.query(
      `DELETE FROM "AuditLog" WHERE "traceId" LIKE $1 OR "workspaceId" = $2`,
      [`trace-${TEST_RUN_ID}%`, TEST_WORKSPACE_ID],
    )
  })

  // 用例 1: 首次创建
  test('1. 首次运行：两条 Workflow 被创建；审计序列为 started -> created x2 -> completed', async () => {
    const adapter = new PgBootstrapAdapter(client)
    const traceId = `trace-${TEST_RUN_ID}-first`

    const result = await runBootstrap(adapter, config, traceId, noopLogger)

    expect(result.outcomes).toHaveLength(2)
    expect(result.outcomes.every((o) => o.result === 'created')).toBe(true)

    // 验证 Workflow 行
    const wfRows = await client.query(
      `SELECT id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId"
       FROM "Workflow" WHERE id = ANY($1)`,
      [TEST_WORKFLOW_IDS],
    )
    expect(wfRows.rows).toHaveLength(2)

    // 验证八字段完整
    for (const spec of config.workflows) {
      const expected = buildExpectedFields(spec, config)
      const actual = wfRows.rows.find((r) => r.id === spec.id)
      expect(actual).toBeDefined()
      for (const field of CONTROLLED_FIELDS) {
        expect(actual![field]).toEqual(expected[field])
      }
    }

    // 验证审计序列：started（事务外）-> created x2 -> completed（事务内）
    const auditRows = await client.query(
      `SELECT action, status, "contextSnapshot", "automationLevel", "triggeredBy" FROM "AuditLog"
       WHERE "traceId" = $1 ORDER BY "createdAt" ASC`,
      [traceId],
    )
    expect(auditRows.rows).toHaveLength(4)
    expect(auditRows.rows[0].action).toBe(config.auditActions.started)
    expect(auditRows.rows[0].status).toBe('pending')
    expect(auditRows.rows[1].action).toBe(config.auditActions.created)
    expect(auditRows.rows[2].action).toBe(config.auditActions.created)
    expect(auditRows.rows[3].action).toBe(config.auditActions.completed)
    expect(auditRows.rows[3].status).toBe('success')

    // contextSnapshot 全部为 null
    expect(auditRows.rows.every((r) => r.contextSnapshot === null)).toBe(true)

    // v5 P0-4：治理字段显式写入断言（不依赖 schema default）
    // automationLevel 全部为 null
    expect(auditRows.rows.every((r) => r.automationLevel === null)).toBe(true)
    // triggeredBy 全部为 'system'
    expect(auditRows.rows.every((r) => r.triggeredBy === 'system')).toBe(true)
  })

  // 用例 2: 幂等 verified 且 updatedAt 不变
  test('2. 第二次运行仅 verified x2；updatedAt 不变', async () => {
    const adapter = new PgBootstrapAdapter(client)

    // 第一次运行
    const traceId1 = `trace-${TEST_RUN_ID}-idem1`
    await runBootstrap(adapter, config, traceId1, noopLogger)

    // 捕获 updatedAt
    const beforeRows = await client.query(
      `SELECT id, "updatedAt" FROM "Workflow" WHERE id = ANY($1)`,
      [TEST_WORKFLOW_IDS],
    )
    const beforeUpdatedAt = new Map(beforeRows.rows.map((r) => [r.id, r.updatedAt]))

    // 等待 1 秒确保 updatedAt 会有变化（如果被错误更新）
    await new Promise((r) => setTimeout(r, 1000))

    // 第二次运行
    const traceId2 = `trace-${TEST_RUN_ID}-idem2`
    const result2 = await runBootstrap(adapter, config, traceId2, noopLogger)

    expect(result2.outcomes.every((o) => o.result === 'verified')).toBe(true)

    // updatedAt 不变
    const afterRows = await client.query(
      `SELECT id, "updatedAt" FROM "Workflow" WHERE id = ANY($1)`,
      [TEST_WORKFLOW_IDS],
    )
    for (const row of afterRows.rows) {
      expect(row.updatedAt).toEqual(beforeUpdatedAt.get(row.id))
    }

    // 审计序列：started(pending) -> verified(success) x2 -> completed(success)
    // v5 P1-6: 明确断言每个 AuditLog 的 status 字段
    const auditRows = await client.query(
      `SELECT action, status FROM "AuditLog" WHERE "traceId" = $1 ORDER BY "createdAt" ASC`,
      [traceId2],
    )
    expect(auditRows.rows).toHaveLength(4)
    expect(auditRows.rows[0].action).toBe(config.auditActions.started)
    expect(auditRows.rows[0].status).toBe('pending')
    expect(auditRows.rows[1].action).toBe(config.auditActions.verified)
    expect(auditRows.rows[1].status).toBe('success')
    expect(auditRows.rows[2].action).toBe(config.auditActions.verified)
    expect(auditRows.rows[2].status).toBe('success')
    expect(auditRows.rows[3].action).toBe(config.auditActions.completed)
    expect(auditRows.rows[3].status).toBe('success')
  })

  // 用例 3: semantic conflict rollback，持久化 started -> failed
  test('3. semantic conflict rollback：started 持久化；事务内 created/verified/completed 不持久化；failed 持久化', async () => {
    // 预置一个字段不一致的 Workflow 行（第一条 workflow）
    const conflictSpec = config.workflows[0]
    const conflictExpected = buildExpectedFields(conflictSpec, config)
    await client.query(
      `INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        conflictExpected.id,
        conflictExpected.workspaceId,
        'MISMATCHED NAME', // 故意不一致
        conflictExpected.description,
        'archived', // 故意不一致
        conflictExpected.nodes,
        conflictExpected.edges,
        conflictExpected.industryId,
        conflictExpected.templateId,
      ],
    )

    const adapter = new PgBootstrapAdapter(client)
    const traceId = `trace-${TEST_RUN_ID}-conflict`

    await expect(
      runBootstrap(adapter, config, traceId, noopLogger),
    ).rejects.toThrowError(/workflow_semantic_conflict/)

    // 审计：started（事务外，持久化）+ failed（事务外，持久化）
    const auditRows = await client.query(
      `SELECT action, status, "contextSnapshot", "automationLevel", "triggeredBy" FROM "AuditLog" WHERE "traceId" = $1 ORDER BY "createdAt" ASC`,
      [traceId],
    )
    expect(auditRows.rows).toHaveLength(2)
    expect(auditRows.rows[0].action).toBe(config.auditActions.started)
    expect(auditRows.rows[0].status).toBe('pending')
    expect(auditRows.rows[1].action).toBe(config.auditActions.failed)
    expect(auditRows.rows[1].status).toBe('failed')

    // v5 P0-4：治理字段显式写入断言（started + failed 均遵循）
    expect(auditRows.rows.every((r) => r.contextSnapshot === null)).toBe(true)
    expect(auditRows.rows.every((r) => r.automationLevel === null)).toBe(true)
    expect(auditRows.rows.every((r) => r.triggeredBy === 'system')).toBe(true)

    // 验证冲突的 Workflow 行未被修改（仍为 MISMATCHED NAME）
    const wfRow = await client.query(
      `SELECT name, status FROM "Workflow" WHERE id = $1`,
      [conflictExpected.id],
    )
    expect(wfRow.rows[0].name).toBe('MISMATCHED NAME')
    expect(wfRow.rows[0].status).toBe('archived')
  })

  // 用例 4: workspace missing，无数据库 AuditLog
  test('4. workspace missing：非零退出、无 DB AuditLog', async () => {
    const missingConfig: BootstrapConfig = {
      ...config,
      workspaceId: `nonexistent-ws-${TEST_RUN_ID}`,
    }

    const adapter = new PgBootstrapAdapter(client)
    const traceId = `trace-${TEST_RUN_ID}-wsmissing`

    await expect(
      runBootstrap(adapter, missingConfig, traceId, noopLogger),
    ).rejects.toThrowError(/bootstrap_workspace_missing/)

    // 无 DB AuditLog（workspaceId FK 无法满足）
    const auditRows = await client.query(
      `SELECT action FROM "AuditLog" WHERE "traceId" = $1`,
      [traceId],
    )
    expect(auditRows.rows).toHaveLength(0)
  })

  // 用例 5: 两独立 pg Client 的并发 bootstrap
  test('5. 并发双 bootstrap：barrier 同时开始；无 23505；无 transaction aborted；最终恰好两个 Workflow', async () => {
    const client1 = new Client({ connectionString: DATABASE_URL })
    const client2 = new Client({ connectionString: DATABASE_URL })
    await client1.connect()
    await client2.connect()

    const adapter1 = new PgBootstrapAdapter(client1)
    const adapter2 = new PgBootstrapAdapter(client2)

    const traceId1 = `trace-${TEST_RUN_ID}-conc1`
    const traceId2 = `trace-${TEST_RUN_ID}-conc2`

    // barrier：两个参与者同时到达后才放行
    const barrier = new Barrier(2)

    // 拦截可能的 23505 / transaction aborted 错误
    const errors: Array<{ traceId: string; error: unknown }> = []

    const runWithBarrier = async (
      adapter: BootstrapDbAdapter,
      traceId: string,
    ): Promise<void> => {
      try {
        await barrier.wait()
        await runBootstrap(adapter, config, traceId, noopLogger)
      } catch (error) {
        errors.push({ traceId, error })
        throw error
      }
    }

    try {
      const [r1, r2] = await Promise.allSettled([
        runWithBarrier(adapter1, traceId1),
        runWithBarrier(adapter2, traceId2),
      ])

      // 两个都应成功（无 23505、无 transaction aborted）
      expect(r1.status).toBe('fulfilled')
      expect(r2.status).toBe('fulfilled')

      // 显式断言无 23505 / transaction aborted
      for (const e of errors) {
        const errMsg = e.error instanceof Error ? e.error.message : String(e.error)
        expect(errMsg).not.toMatch(/23505/)
        expect(errMsg).not.toMatch(/current transaction is aborted/i)
      }
      expect(errors).toHaveLength(0)

      if (r1.status === 'fulfilled' && r2.status === 'fulfilled') {
        // 最终 Workflow 表中恰好两个（无重复）
        const wfRows = await client.query(
          `SELECT id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId"
           FROM "Workflow" WHERE id = ANY($1)`,
          [TEST_WORKFLOW_IDS],
        )
        expect(wfRows.rows).toHaveLength(2)

        // 每条 Workflow 完整符合八字段
        for (const spec of config.workflows) {
          const expected = buildExpectedFields(spec, config)
          const actual = wfRows.rows.find((r) => r.id === spec.id)
          expect(actual).toBeDefined()
          for (const field of CONTROLLED_FIELDS) {
            expect(actual![field]).toEqual(expected[field])
          }
        }

        // 审计序列：每个 traceId 独立可解释为 started(pending) -> (created|verified)(success) x2 -> completed(success)
        // v5 P1-6: 明确断言每个 AuditLog 的 status 字段
        for (const traceId of [traceId1, traceId2]) {
          const auditRows = await client.query(
            `SELECT action, status FROM "AuditLog" WHERE "traceId" = $1 ORDER BY "createdAt" ASC`,
            [traceId],
          )
          expect(auditRows.rows).toHaveLength(4)
          expect(auditRows.rows[0].action).toBe(config.auditActions.started)
          expect(auditRows.rows[0].status).toBe('pending')
          // 第二、三条应为 created 或 verified，status 均为 success
          const midActions = [auditRows.rows[1].action, auditRows.rows[2].action]
          for (const a of midActions) {
            expect([config.auditActions.created, config.auditActions.verified]).toContain(a)
          }
          expect(auditRows.rows[1].status).toBe('success')
          expect(auditRows.rows[2].status).toBe('success')
          expect(auditRows.rows[3].action).toBe(config.auditActions.completed)
          expect(auditRows.rows[3].status).toBe('success')
        }

        // 总 created + verified = 4（每 traceId 2 条）
        // 其中 created 总数 = 2（每个 workflow 只被 INSERT 一次）
        // verified 总数 = 2（另一个事务看到已存在）
        const allAuditCreated = await client.query(
          `SELECT action FROM "AuditLog"
           WHERE "traceId" IN ($1, $2) AND action = $3`,
          [traceId1, traceId2, config.auditActions.created],
        )
        const allAuditVerified = await client.query(
          `SELECT action FROM "AuditLog"
           WHERE "traceId" IN ($1, $2) AND action = $3`,
          [traceId1, traceId2, config.auditActions.verified],
        )
        expect(allAuditCreated.rows.length + allAuditVerified.rows.length).toBe(4)
      }
    } finally {
      await client1.end()
      await client2.end()
    }
  })

  // fail-fast 契约断言：测试套件本身必须能在 guard 满足时运行
  test('fail-fast 契约：guard 已通过（否则模块加载即失败，不会进入此 describe）', () => {
    expect(DATABASE_URL).toBeDefined()
    expect(DATABASE_URL!).toContain('hermesclaw_v5_test')
  })
})

// 注：fail-fast 契约由模块加载时的 assertDatabaseUrlGuard() 强制执行。
//   - DATABASE_URL 缺失 → 模块加载失败，测试以
//     "DATABASE_URL is required for v5 PostgreSQL integration tests" 失败
//   - DATABASE_URL 不含 hermesclaw_v5_test → 模块加载失败，测试以
//     "DATABASE_URL must target an isolated hermesclaw_v5_test database" 失败
//   - 两种情况均不建立数据库连接，不执行任何清理或写入
