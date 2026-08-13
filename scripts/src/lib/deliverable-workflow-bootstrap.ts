/**
 * deliverable-workflow-bootstrap.ts
 *
 * Hermes 系统级 Workflow 占位行的唯一共享状态机。
 * 补齐 search.workflow.v1 / research.workflow.v1，消除 WorkflowRun FK 违反。
 *
 * v5 审计事务边界（P0-1 修复）：
 *   1. workspaceExists（只读，事务外）
 *   2. adapter.insertAuditLog(started)  ← 事务外
 *   3. adapter.beginTransaction(tx => {
 *        tx.acquireAdvisoryLocks(sorted workflow IDs)
 *        tx.findWorkflowForUpdate(...)
 *        tx.insertWorkflow(...) 或语义验证
 *        tx.insertAuditLog(created|verified)
 *        tx.insertAuditLog(completed)
 *      })
 *   4. catch: 事务已 rollback → adapter.insertAuditLog(failed) ← 事务外
 *
 * 严格约束：
 *   - started 和 failed 只能用 adapter.insertAuditLog（事务外）
 *   - created / verified / completed 只能用 tx.insertAuditLog（事务内）
 *   - 外部 AuditLog 写入失败不得掩盖原始 bootstrap 错误
 *   - workspace missing 不得尝试 failed audit
 *   - 失败审计职责只在 runBootstrap 内部，调用方不得重复 writeFailedAudit
 *   - 禁止 ON CONFLICT DO UPDATE
 *   - contextSnapshot 固定 NULL
 *   - 受控字段比对完整 8 项
 */

// ── 类型定义 ──

/** Workflow 配置中每条 workflow 的契约 */
export interface WorkflowSpec {
  id: string
  name: string
  description: string
  expectedIntentActionType: string
  expectedTaskEnvelopeActionType: string
}

/** 审计动作标识集合 */
export interface AuditActions {
  started: string
  created: string
  verified: string
  completed: string
  failed: string
}

/** 顶层配置文件结构 */
export interface BootstrapConfig {
  version: string
  source: string
  workspaceId: string
  auditActions: AuditActions
  workflows: WorkflowSpec[]
}

/** 数据库中既有的 Workflow 行（受控比对字段集合） */
export interface WorkflowRecord {
  id: string
  workspaceId: string
  name: string
  description: string
  status: string
  nodes: string
  edges: string
  industryId: string | null
  templateId: string | null
}

/** 期望的 Workflow 字段（由 spec + config 派生，硬编码空 DAG 与 active 状态） */
export interface ExpectedWorkflowFields {
  id: string
  workspaceId: string
  name: string
  description: string
  status: string
  nodes: string
  edges: string
  industryId: string | null
  templateId: string | null
}

/** AuditLog 写入输入（治理字段显式写入，不依赖 schema default） */
export interface AuditInput {
  workspaceId: string
  actor: string
  action: string
  targetType: string
  targetId: string
  detail: string
  riskLevel: 'low' | 'medium' | 'high'
  status: 'pending' | 'success' | 'failed'
  traceId: string
  /** v5 硬约束：固定 null，不写上下文快照 */
  contextSnapshot: null
  /** v5 P0-4 硬约束：固定 null，显式写入，不依赖 schema default */
  automationLevel: null
  /** v5 P0-4 硬约束：固定 'system'，显式写入，不依赖 schema default */
  triggeredBy: 'system'
}

/** 单条 workflow 的 bootstrap 结果 */
export interface BootstrapOutcome {
  id: string
  result: 'created' | 'verified'
}

/** 整体 bootstrap 结果 */
export interface BootstrapResult {
  traceId: string
  outcomes: BootstrapOutcome[]
}

/** 结构化日志接口（注入，避免依赖具体 logger 实现） */
export interface StructuredLogger {
  info(event: string, fields?: Record<string, unknown>): void
  warn(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

/**
 * BootstrapDbAdapter —— 外层（事务外）DB adapter 接口。
 *
 * 职责：
 *   - workspaceExists：只读校验 workspace 是否存在
 *   - beginTransaction：开启 PostgreSQL 事务，返回事务内 adapter
 *   - insertAuditLog：事务外写 started / failed audit
 */
export interface BootstrapDbAdapter {
  workspaceExists(workspaceId: string): Promise<boolean>
  beginTransaction<T>(fn: (tx: BootstrapTxAdapter) => Promise<T>): Promise<T>
  insertAuditLog(input: AuditInput): Promise<void>
}

/**
 * BootstrapTxAdapter —— 事务内 DB adapter 接口。
 *
 * 职责：
 *   - acquireAdvisoryLocks：获取 PostgreSQL advisory transaction lock（按排序顺序）
 *   - findWorkflowForUpdate：SELECT ... FOR UPDATE 读取 Workflow 行
 *   - insertWorkflow：INSERT 新 Workflow 行
 *   - insertAuditLog：事务内写 created / verified / completed audit
 */
export interface BootstrapTxAdapter {
  acquireAdvisoryLocks(lockKeys: readonly string[]): Promise<void>
  findWorkflowForUpdate(workflowId: string): Promise<WorkflowRecord | null>
  insertWorkflow(spec: WorkflowSpec, expected: ExpectedWorkflowFields): Promise<void>
  insertAuditLog(input: AuditInput): Promise<void>
}

// ── 受控字段定义 ──

/**
 * 受控比对字段完整集合。
 * 任一字段不一致 → 抛 workflow_semantic_conflict，不覆盖。
 *
 * 注意：排除 id（主键）、createdAt、updatedAt（由 DB 管理）。
 */
export const CONTROLLED_FIELDS = [
  'workspaceId',
  'name',
  'description',
  'status',
  'nodes',
  'edges',
  'industryId',
  'templateId',
] as const

// ── 配置校验 ──

/**
 * 校验配置文件结构。
 * 校验失败时抛出错误，不返回 false。
 */
export function validateConfig(config: unknown): asserts config is BootstrapConfig {
  if (!config || typeof config !== 'object') {
    throw new Error('[validateConfig] config 不是对象')
  }
  const c = config as Record<string, unknown>

  if (typeof c.version !== 'string' || !c.version) {
    throw new Error('[validateConfig] version 缺失或非字符串')
  }
  if (typeof c.source !== 'string' || !c.source) {
    throw new Error('[validateConfig] source 缺失或非字符串')
  }
  if (typeof c.workspaceId !== 'string' || !c.workspaceId) {
    throw new Error('[validateConfig] workspaceId 缺失或非字符串')
  }

  if (!c.auditActions || typeof c.auditActions !== 'object') {
    throw new Error('[validateConfig] auditActions 缺失或非对象')
  }
  const a = c.auditActions as Record<string, unknown>
  for (const k of ['started', 'created', 'verified', 'completed', 'failed'] as const) {
    if (typeof a[k] !== 'string' || !a[k]) {
      throw new Error(`[validateConfig] auditActions.${k} 缺失或非字符串`)
    }
  }

  if (!Array.isArray(c.workflows) || c.workflows.length === 0) {
    throw new Error('[validateConfig] workflows 为空或非数组')
  }
  for (const w of c.workflows) {
    if (!w || typeof w !== 'object') {
      throw new Error('[validateConfig] workflow 非对象')
    }
    const row = w as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id) {
      throw new Error('[validateConfig] workflow.id 缺失')
    }
    if (typeof row.name !== 'string' || !row.name) {
      throw new Error(`[validateConfig] ${row.id}: name 缺失`)
    }
    if (typeof row.description !== 'string') {
      throw new Error(`[validateConfig] ${row.id}: description 缺失`)
    }
    if (typeof row.expectedIntentActionType !== 'string' || !row.expectedIntentActionType) {
      throw new Error(`[validateConfig] ${row.id}: expectedIntentActionType 缺失`)
    }
    if (typeof row.expectedTaskEnvelopeActionType !== 'string' || !row.expectedTaskEnvelopeActionType) {
      throw new Error(`[validateConfig] ${row.id}: expectedTaskEnvelopeActionType 缺失`)
    }
  }
}

// ── 期望字段构造 ──

/**
 * 由 spec + config 派生期望的 Workflow 字段。
 *
 * 硬编码：
 *   - status = "active"
 *   - nodes = "[]"
 *   - edges = "[]"
 *   - industryId = null（Hermes 系统级 Workflow，不绑定 Industry Pack）
 *   - templateId = null
 *
 * 这些字段不从 config 读取，避免 config 与代码语义漂移。
 */
export function buildExpectedFields(
  spec: WorkflowSpec,
  config: BootstrapConfig,
): ExpectedWorkflowFields {
  return {
    id: spec.id,
    workspaceId: config.workspaceId,
    name: spec.name,
    description: spec.description,
    status: 'active',
    nodes: '[]',
    edges: '[]',
    industryId: null,
    templateId: null,
  }
}

// ── 字段比对 ──

export interface WorkflowMismatch {
  field: (typeof CONTROLLED_FIELDS)[number]
  expected: unknown
  actual: unknown
}

/**
 * 计算期望字段与实际字段的差异。
 * 返回所有不一致的字段。
 */
export function diffWorkflow(
  expected: ExpectedWorkflowFields,
  actual: WorkflowRecord,
): WorkflowMismatch[] {
  const mismatches: WorkflowMismatch[] = []
  for (const field of CONTROLLED_FIELDS) {
    if (expected[field] !== actual[field]) {
      mismatches.push({
        field,
        expected: expected[field],
        actual: actual[field],
      })
    }
  }
  return mismatches
}

/**
 * 严格 verify：既有 Workflow 行的受控字段必须与 expected 完全一致。
 * 不一致 → 抛 workflow_semantic_conflict（不覆盖、不回滚）。
 */
export function assertWorkflowMatches(
  actual: WorkflowRecord,
  expected: ExpectedWorkflowFields,
  workflowId: string,
): void {
  const mismatches = diffWorkflow(expected, actual)
  if (mismatches.length > 0) {
    const detail = mismatches
      .map(
        (m) =>
          `${m.field}: expected=${JSON.stringify(m.expected)} actual=${JSON.stringify(m.actual)}`,
      )
      .join('; ')
    throw new Error(
      `workflow_semantic_conflict:${workflowId} 已存在但字段不一致（不覆盖）：${detail}`,
    )
  }
}

// ── 错误脱敏 ──

/**
 * 脱敏错误信息：移除 DATABASE_URL、token、query 原文等敏感信息，截断至 200 字符。
 *
 * 禁止包含：DATABASE_URL 连接串、token/API key、query 原文、connector response。
 */
export function redactErrorMessage(message: string): string {
  let redacted = message
  // 移除可能的 PostgreSQL 连接串
  redacted = redacted.replace(/postgresql?:\/\/[^\s'"]+/gi, '[REDACTED_DB_URL]')
  // 移除可能的 token
  redacted = redacted.replace(/token[=:]\s*[^\s;,&]+/gi, 'token=[REDACTED]')
  // 移除可能的 Authorization header
  redacted = redacted.replace(/authorization[=:]\s*[^\s;,&]+/gi, 'authorization=[REDACTED]')
  // 截断至 200 字符
  return redacted.slice(0, 200)
}

// ── AuditLog detail 构造（脱敏白名单） ──

/**
 * 构造 AuditLog.detail 字符串。
 *
 * 脱敏白名单字段：source、version、action、workflowId、结果、脱敏错误码、traceId。
 * 禁止包含：query 原文、connector response、token/API key、完整 contextSnapshot。
 */
export function buildAuditDetail(
  phase: 'started' | 'created' | 'verified' | 'completed' | 'failed',
  config: BootstrapConfig,
  traceId: string,
  extras?: {
    workflowId?: string
    outcome?: string
    error?: string
  },
): string {
  const base = `source=${config.source} version=${config.version} phase=${phase} traceId=${traceId}`
  if (phase === 'created' && extras?.workflowId) {
    return `${base} workflowId=${extras.workflowId} result=created`
  }
  if (phase === 'verified' && extras?.workflowId) {
    return `${base} workflowId=${extras.workflowId} result=verified`
  }
  if (phase === 'completed' && extras?.outcome) {
    return `${base} outcomes=${extras.outcome}`
  }
  if (phase === 'failed' && extras?.error) {
    // 错误信息已脱敏，截断至 200 字符
    const truncatedError = extras.error.slice(0, 200)
    return `${base} errorCode=${truncatedError}`
  }
  return base
}

/** 构造 AuditLog 写入输入 */
export function buildAuditInput(
  phase: 'started' | 'created' | 'verified' | 'completed' | 'failed',
  spec: WorkflowSpec | null,
  config: BootstrapConfig,
  traceId: string,
  errorOrOutcome?: string,
): AuditInput {
  const targetId = spec ? spec.id : `bootstrap-${traceId}`
  const riskLevel: AuditInput['riskLevel'] = phase === 'failed' ? 'high' : 'low'
  const status: AuditInput['status'] = phase === 'failed' ? 'failed' : phase === 'started' ? 'pending' : 'success'

  let action: string
  switch (phase) {
    case 'started':
      action = config.auditActions.started
      break
    case 'created':
      action = config.auditActions.created
      break
    case 'verified':
      action = config.auditActions.verified
      break
    case 'completed':
      action = config.auditActions.completed
      break
    case 'failed':
      action = config.auditActions.failed
      break
  }

  return {
    workspaceId: config.workspaceId,
    actor: 'system',
    action,
    targetType: 'workflow',
    targetId,
    detail: buildAuditDetail(phase, config, traceId, {
      workflowId: spec?.id,
      outcome: phase === 'completed' ? errorOrOutcome : undefined,
      error: phase === 'failed' ? errorOrOutcome : undefined,
    }),
    riskLevel,
    status,
    traceId,
    contextSnapshot: null,
    // v5 P0-4：治理字段显式写入，不依赖 schema default
    automationLevel: null,
    triggeredBy: 'system',
  }
}

// ── 错误识别 ──

/**
 * 判断错误是否为 workspace missing 错误。
 * workspace missing 时 AuditLog FK 无法满足，不得尝试写 DB audit。
 */
export function isWorkspaceMissingError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message.includes('bootstrap_workspace_missing')
  }
  return false
}

// ── 状态机核心 ──

/**
 * runBootstrap —— 唯一共享状态机入口。
 *
 * 三段式审计事务边界：
 *   1. workspaceExists（只读，事务外）
 *      - 缺失 → throw bootstrap_workspace_missing（不写任何 AuditLog，只结构化日志）
 *   2. adapter.insertAuditLog(started) ← 事务外
 *   3. adapter.beginTransaction(async tx => {
 *        tx.acquireAdvisoryLocks(sorted workflow IDs)
 *        tx.findWorkflowForUpdate(...)
 *        tx.insertWorkflow(...) 或 assertWorkflowMatches
 *        tx.insertAuditLog(created|verified)
 *        tx.insertAuditLog(completed)
 *      })
 *   4. catch:
 *      - 事务已 rollback（created/verified/completed 全部不持久化）
 *      - adapter.insertAuditLog(failed) ← 事务外
 *      - failed audit 写入失败 → 只记 audit_failure_write_failed 日志，不掩盖原始错误
 *      - throw 原始 error
 *
 * 并发安全：
 *   - advisory xact lock 按 workflow ID 排序后获取，避免死锁
 *   - 同一 workflow ID 的并发事务串行化，第二个事务看到第一个的 INSERT
 *   - 不进入 unique violation 路径，避免 transaction aborted
 *
 * 失败审计单职责：
 *   - 失败审计只在 runBootstrap 内部写入，调用方不得重复 writeFailedAudit
 *   - writeFailedAudit 已移除（不再导出）
 */
export async function runBootstrap(
  adapter: BootstrapDbAdapter,
  config: BootstrapConfig,
  traceId: string,
  log: StructuredLogger,
): Promise<BootstrapResult> {
  validateConfig(config)

  // 1. 只读校验 workspace（事务外）
  const wsExists = await adapter.workspaceExists(config.workspaceId)
  if (!wsExists) {
    // workspace missing：不写 started、不写 failed、不进入事务
    // AuditLog.workspaceId FK 无法满足，任何 DB audit 都会失败
    log.error('bootstrap_workspace_missing', {
      workspaceId: config.workspaceId,
      traceId,
      dbAuditWritten: false,
    })
    throw new Error(`bootstrap_workspace_missing:${config.workspaceId}`)
  }

  // 2. 事务外写 started audit（pending 状态）
  //    started 必须在事务外持久化，确保即使事务 rollback 也能追溯 bootstrap 尝试
  await adapter.insertAuditLog(buildAuditInput('started', null, config, traceId))

  // 3. 事务内执行 bootstrap（created / verified / completed 全部在事务内）
  try {
    const result = await adapter.beginTransaction(async (tx) => {
      // advisory lock：按排序后的 workflow ID 获取，串行化并发 create
      const lockKeys = config.workflows.map((w) => w.id).sort()
      await tx.acquireAdvisoryLocks(lockKeys)

      const outcomes: BootstrapOutcome[] = []

      for (const spec of config.workflows) {
        const expected = buildExpectedFields(spec, config)
        const existing = await tx.findWorkflowForUpdate(spec.id)

        if (existing === null) {
          // 不存在 → INSERT
          await tx.insertWorkflow(spec, expected)
          await tx.insertAuditLog(buildAuditInput('created', spec, config, traceId))
          outcomes.push({ id: spec.id, result: 'created' })
          log.info('bootstrap_workflow_created', {
            workflowId: spec.id,
            traceId,
          })
        } else {
          // 存在 → 严格 verify，不覆盖
          assertWorkflowMatches(existing, expected, spec.id)
          await tx.insertAuditLog(buildAuditInput('verified', spec, config, traceId))
          outcomes.push({ id: spec.id, result: 'verified' })
          log.info('bootstrap_workflow_verified', {
            workflowId: spec.id,
            traceId,
          })
        }
      }

      // 写 audit completed（含 outcomes 摘要）
      const outcomeSummary = outcomes.map((o) => `${o.id}:${o.result}`).join(',')
      await tx.insertAuditLog(
        buildAuditInput('completed', null, config, traceId, outcomeSummary),
      )

      log.info('bootstrap_completed', {
        traceId,
        outcomes,
      })

      return { traceId, outcomes }
    })
    return result
  } catch (error) {
    // 事务已 rollback：created / verified / completed 全部不持久化
    // 事务外写 failed audit（单职责，调用方不再重复写）
    const originalError = error instanceof Error ? error : new Error(String(error))
    const redactedError = redactErrorMessage(originalError.message)

    try {
      await adapter.insertAuditLog(
        buildAuditInput('failed', null, config, traceId, redactedError),
      )
    } catch (auditErr) {
      // failed audit 写入失败 → 只结构化日志，不掩盖原始错误
      log.error('audit_failure_write_failed', {
        traceId,
        originalError: redactedError,
        auditError:
          auditErr instanceof Error
            ? redactErrorMessage(auditErr.message)
            : String(auditErr),
      })
    }

    throw originalError
  }
}
