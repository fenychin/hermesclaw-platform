/**
 * HarnessPlan 四类收敛器（N3-3）
 *
 * 纯函数：schema / evidence / conflict / policy 四类确定性收敛。
 * 铁律：无法确定性判定时返回 manual_review 并走 escalate，禁止用 LLM 裁决；
 *       conflict 检出后禁止「投票平均」，必须 blocked/escalate。
 * 零 DB / 零 I/O / 零副作用。
 */
import type {
  HarnessNodeResultV1,
  HarnessConvergenceResultV1,
  ConvergenceOutcome,
} from "@orrix/agent-os/event-contracts"

const PASS: ConvergenceOutcome = "pass"
const FAIL: ConvergenceOutcome = "fail"
const MANUAL: ConvergenceOutcome = "manual_review"

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** 深取输出中的字段值（点分路径）。 */
function getField(output: Record<string, unknown>, field: string): unknown {
  return field.split(".").reduce<unknown>((acc, key) => {
    if (isObject(acc)) return acc[key]
    return undefined
  }, output)
}

/**
 * Schema 收敛：输出为对象且包含全部必填字段。
 * 全量 schema 校验需 schema registry（N3 最小：结构存在性检查）。
 */
export function convergeSchema(
  output: unknown,
  requiredKeys: string[],
): ConvergenceOutcome {
  if (!isObject(output)) return FAIL
  for (const key of requiredKeys) {
    if (getField(output, key) === undefined) return FAIL
  }
  return PASS
}

/**
 * Evidence 收敛：证据引用覆盖率 ≥ minCoverage。
 * 无证据要求时返回 manual_review（无法确定性判定）。
 * 去重后按「独立证据引用数 / 要求类型数」计（缓解同类型重复刷高覆盖率；
 * 类型级精确映射需 typed evidence，N3 后接）。
 *
 * evidenceRef 格式约定（第 1 步，KB ↔ 1+N+1 桥接）：
 * - `skill:${skillId}@${version}` — CAPABILITY 技能执行证据（capability-executor）
 * - `<receiptId>`（裸）— ACTION 外部动作回执（executor.verifyActionReceipt）
 * - `knowledge:${receiptId}` — 知识检索证据回执（knowledge/harness-bridge）
 * 三种格式统一进入去重计数，使知识证据能作为 VALIDATOR 节点 evidence 收敛的
 * 合法输入（D2 证据收敛维度），不区分前缀做类型级映射（留待 typed evidence）。
 */
export function convergeEvidence(
  evidenceRefs: string[],
  requiredEvidenceTypes: string[],
  minCoverage: number,
): ConvergenceOutcome {
  if (requiredEvidenceTypes.length === 0) return MANUAL
  const distinct = new Set(evidenceRefs).size
  const coverage = distinct / requiredEvidenceTypes.length
  return coverage >= minCoverage ? PASS : FAIL
}

export interface ConflictFinding {
  nodeId: string
  field: string
  values: unknown[]
}

/** Conflict 收敛：多节点对同一关键字段产生不同值时判定冲突（确定性，禁止投票平均）。 */
export function convergeConflict(
  nodeResults: HarnessNodeResultV1[],
  conflictFields: string[],
): { outcome: ConvergenceOutcome; conflicts: ConflictFinding[] } {
  const conflicts: ConflictFinding[] = []
  for (const field of conflictFields) {
    const valuesByNode = new Map<string, { value: unknown; nodeIds: string[] }>()
    for (const r of nodeResults) {
      if (!isObject(r.output)) continue
      const v = getField(r.output, field)
      if (v === undefined) continue
      const key = JSON.stringify(v)
      if (!valuesByNode.has(key)) valuesByNode.set(key, { value: v, nodeIds: [] })
      valuesByNode.get(key)!.nodeIds.push(r.nodeId)
    }
    if (valuesByNode.size > 1) {
      conflicts.push({
        nodeId: [...valuesByNode.values()].flatMap((e) => e.nodeIds).join(","),
        field,
        values: [...valuesByNode.values()].map((e) => e.value),
      })
    }
  }
  return conflicts.length > 0 ? { outcome: FAIL, conflicts } : { outcome: PASS, conflicts }
}

/** Policy 收敛：输出的工具范围不得超出授权 scope。 */
export function convergePolicy(
  output: unknown,
  allowedToolScopes: string[],
): ConvergenceOutcome {
  if (!isObject(output)) return PASS
  const usedScopes = Array.isArray(output.toolScopes) ? (output.toolScopes as string[]) : []
  if (usedScopes.length === 0) return PASS
  const allowed = new Set(allowedToolScopes)
  return usedScopes.every((s) => allowed.has(s)) ? PASS : FAIL
}

export interface ConvergeConfig {
  schemaRequiredKeys: string[]
  evidenceRequiredTypes: string[]
  evidenceMinCoverage: number
  conflictFields: string[]
  allowedToolScopes: string[]
}

/** 汇总四类收敛，产出 HarnessConvergenceResultV1。 */
export function convergeAll(
  nodeResults: HarnessNodeResultV1[],
  config: ConvergeConfig,
): HarnessConvergenceResultV1 {
  const schemaOutcome = nodeResults.every((r) => convergeSchema(r.output, config.schemaRequiredKeys) === PASS)
    ? PASS
    : FAIL

  const evidenceOutcome = convergeEvidence(
    nodeResults.flatMap((r) => r.evidenceRefs),
    config.evidenceRequiredTypes,
    config.evidenceMinCoverage,
  )

  const conflict = convergeConflict(nodeResults, config.conflictFields)

  const policyOutcome = nodeResults.every((r) => convergePolicy(r.output, config.allowedToolScopes) === PASS)
    ? PASS
    : FAIL

  const anyFail = [schemaOutcome, evidenceOutcome, conflict.outcome, policyOutcome].includes(FAIL)
  const anyManual = [schemaOutcome, evidenceOutcome, conflict.outcome, policyOutcome].includes(MANUAL)

  const disposition = anyFail ? (conflict.outcome === FAIL ? "escalate" : "blocked") : anyManual ? "escalate" : "complete"

  return {
    schema: schemaOutcome,
    evidence: evidenceOutcome,
    conflict: conflict.outcome,
    policy: policyOutcome,
    conflicts: conflict.conflicts.map((c) => ({ nodeId: c.nodeId, field: c.field, values: c.values })),
    disposition,
  }
}
