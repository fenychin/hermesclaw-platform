#!/usr/bin/env node
/**
 * seed-deliverable-workflows.ts
 *
 * 生产/Docker 入口：用 pg Client 实现 BootstrapDbAdapter + BootstrapTxAdapter，
 * 调用 runBootstrap 共享状态机。
 *
 * 运行方式：
 *   - 开发：pnpm seed:deliverable-workflows
 *   - 生产/Docker：node scripts/dist/seed-deliverable-workflows.js
 *
 * 失败行为：非零退出（禁止 || true 吞错）。
 *
 * v5 关键约束：
 *   1. advisory transaction lock 使用 hashtextextended(key, 0)（int8，固定 seed=0）
 *   2. SELECT ... FOR UPDATE 读取 Workflow 行
 *   3. INSERT 新行；既有行严格 verify，不覆盖
 *   4. AuditLog.contextSnapshot 显式写入 NULL
 *   5. workspace missing 时不写 DB audit
 */

// @ts-expect-error pg 在根 node_modules 中无类型声明（@types/pg 仅在 apps/web 作用域）
import { Client } from 'pg'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  runBootstrap,
  validateConfig,
  type BootstrapDbAdapter,
  type BootstrapTxAdapter,
  type BootstrapConfig,
  type WorkflowRecord,
  type WorkflowSpec,
  type ExpectedWorkflowFields,
  type AuditInput,
  type StructuredLogger,
} from './lib/deliverable-workflow-bootstrap'

// ── 配置加载 ──

const CONFIG_PATH = join(__dirname, '..', 'config', 'deliverable-workflows.config.json')

function loadAndValidateConfig(configPath: string): BootstrapConfig {
  const raw = readFileSync(configPath, 'utf-8')
  const config = JSON.parse(raw)
  validateConfig(config)
  return config
}

// ── 结构化日志 ──

const structuredLog: StructuredLogger = {
  info(event, fields) {
    console.log(JSON.stringify({ level: 'info', event, ...fields }))
  },
  warn(event, fields) {
    console.warn(JSON.stringify({ level: 'warn', event, ...fields }))
  },
  error(event, fields) {
    console.error(JSON.stringify({ level: 'error', event, ...fields }))
  },
}

// ── pg Client Adapter 实现 ──

/**
 * PgBootstrapTxAdapter —— 事务内 adapter。
 * 所有操作在同一个 client + 同一个 transaction 内完成。
 */
class PgBootstrapTxAdapter implements BootstrapTxAdapter {
  constructor(private readonly client: Client) {}

  /**
   * 获取 PostgreSQL advisory transaction lock。
   *
   * - 使用 pg_advisory_xact_lock(hashtextextended(key, 0))（int8 版本，固定 seed=0）
   * - lockKeys 必须按排序顺序传入（由 runBootstrap 保证）
   * - 锁在事务 COMMIT/ROLLBACK 时自动释放
   *
   * 不使用 hashtext（int4）的原因：int8 空间更大，碰撞概率更低。
   */
  async acquireAdvisoryLocks(lockKeys: readonly string[]): Promise<void> {
    for (const key of lockKeys) {
      await this.client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [key],
      )
    }
  }

  /**
   * SELECT ... FOR UPDATE：读取 Workflow 行并加行锁。
   * advisory lock 已串行化，FOR UPDATE 为双保险。
   */
  async findWorkflowForUpdate(workflowId: string): Promise<WorkflowRecord | null> {
    const result = await this.client.query<WorkflowRecord>(
      `SELECT id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId"
       FROM "Workflow"
       WHERE id = $1
       FOR UPDATE`,
      [workflowId],
    )
    return result.rows[0] ?? null
  }

  /** INSERT 新 Workflow 行 */
  async insertWorkflow(
    spec: WorkflowSpec,
    expected: ExpectedWorkflowFields,
  ): Promise<void> {
    await this.client.query(
      `INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())`,
      [
        // v5 P0-4：使用 spec.id（系统级 Workflow 契约 ID），不读取 expected.id
        spec.id,
        expected.workspaceId,
        expected.name,
        expected.description,
        expected.status,
        expected.nodes,
        expected.edges,
        expected.industryId,
        expected.templateId,
      ],
    )
  }

  /**
   * INSERT AuditLog。
   * v5 P0-4 硬约束：治理字段显式写入，不依赖 schema default。
   *   - contextSnapshot = NULL
   *   - automationLevel = NULL
   *   - triggeredBy = 'system'
   */
  async insertAuditLog(input: AuditInput): Promise<void> {
    await this.client.query(
      `INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        input.workspaceId,
        input.actor,
        input.action,
        input.targetType,
        input.targetId,
        input.detail,
        input.riskLevel,
        input.status,
        input.contextSnapshot,        // 固定 null
        input.automationLevel,        // 固定 null（P0-4）
        input.triggeredBy,            // 固定 'system'（P0-4）
        input.traceId,
      ],
    )
  }
}

/**
 * PgBootstrapAdapter —— 外层（事务外）adapter。
 * 负责开启事务、workspace 校验、事务外 failed audit 写入。
 */
class PgBootstrapAdapter implements BootstrapDbAdapter {
  constructor(private readonly client: Client) {}

  async workspaceExists(workspaceId: string): Promise<boolean> {
    const result = await this.client.query(
      `SELECT id FROM "Workspace" WHERE id = $1`,
      [workspaceId],
    )
    return (result.rowCount ?? 0) === 1
  }

  /**
   * 开启 PostgreSQL 事务。
   * 成功 COMMIT，失败 ROLLBACK。
   */
  async beginTransaction<T>(
    fn: (tx: BootstrapTxAdapter) => Promise<T>,
  ): Promise<T> {
    await this.client.query('BEGIN')
    try {
      const result = await fn(new PgBootstrapTxAdapter(this.client))
      await this.client.query('COMMIT')
      return result
    } catch (error) {
      try {
        await this.client.query('ROLLBACK')
      } catch {
        // ROLLBACK 失败时忽略；原始错误优先
      }
      throw error
    }
  }

  /**
   * 事务外写 AuditLog（用于 failed audit）。
   * 独立调用，不在事务内。
   * v5 P0-4 硬约束：治理字段显式写入，不依赖 schema default。
   */
  async insertAuditLog(input: AuditInput): Promise<void> {
    await this.client.query(
      `INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        input.workspaceId,
        input.actor,
        input.action,
        input.targetType,
        input.targetId,
        input.detail,
        input.riskLevel,
        input.status,
        input.contextSnapshot,        // 固定 null
        input.automationLevel,        // 固定 null（P0-4）
        input.triggeredBy,            // 固定 'system'（P0-4）
        input.traceId,
      ],
    )
  }
}

// ── 主流程 ──

async function main(): Promise<void> {
  const config = loadAndValidateConfig(CONFIG_PATH)
  const traceId = `trace-bootstrap-${Date.now()}`

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
  })
  await client.connect()

  const adapter = new PgBootstrapAdapter(client)

  try {
    const result = await runBootstrap(adapter, config, traceId, structuredLog)
    structuredLog.info('bootstrap_completed', {
      traceId: result.traceId,
      outcomes: result.outcomes,
    })
  } catch (error) {
    // v5: runBootstrap 内部已负责写 failed audit（事务外单职责）
    //   - workspace missing：不写 DB audit，只输出 bootstrap_workspace_missing 结构化日志
    //   - 其他失败：事务外写 failed audit，失败时记 audit_failure_write_failed
    // 调用方不得重复 writeFailedAudit
    structuredLog.error('bootstrap_failed', {
      traceId,
      error: error instanceof Error ? error.message : String(error),
    })
    process.exitCode = 1
  } finally {
    await client.end()
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ level: 'error', event: 'bootstrap_fatal', error: e instanceof Error ? e.message : String(e) }))
  process.exit(1)
})
