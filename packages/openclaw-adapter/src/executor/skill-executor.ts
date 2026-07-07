/**
 * Skill Config Validator — 技能配置校验（OpenClaw Execution Runtime 域）
 *
 * P1-2 重命名（2026-07-07）：原 executeSkillTest → validateSkillConfig
 * 消除与 apps/web/src/lib/server/workflow/skill-executor.ts（L3 真源）的命名歧义。
 * 此模块仅做配置校验（解析 JSON schema + status='active' 检查），不调 LLM。
 * L3 真实技能执行由 workflow/skill-executor.ts 的 executeSkillNode 负责。
 *
 * 职责（CLAUDE.md §5）：
 * 1. 接收已校验的 Skill 数据（不直接读 DB）；
 * 2. 解析 inputSchema / outputSchema / scenarios 字段，校验配置完整性；
 * 3. 通过 deps 输出 ExecutionEvent / Receipt（依赖注入，不耦合 prisma）。
 *
 * 边界：
 * - 不读写数据库（由调用方注入数据）；
 * - 不调用 LLM Provider（由 runModel deps 注入）；
 * - 不做 L1-L4 决策（由 Hermes Kernel 在外层完成）；
 * - 不执行真实技能调用（仅配置校验，真实执行走 workflow/skill-executor.ts）。
 */

import type { ExecutionEvent } from '@hermesclaw/event-contracts'

/**
 * 已加载的 Skill 数据（与 Prisma Skill 兼容的最小结构）。
 * 调用方负责从存储层读取并传入。
 */
export interface SkillRecord {
  id: string
  name: string
  automationLevel: string
  version: string
  status: string
  inputSchema: string  // JSON 字符串
  outputSchema: string // JSON 字符串
  scenarios: string    // JSON 字符串
}

/**
 * 技能测试输入。
 */
export interface SkillTestInput {
  skill: SkillRecord
  taskId?: string
  workflowRunId?: string
}

/**
 * Skill 执行依赖注入。
 *
 * 全部为可选（默认实现走纯计算路径，便于单测）。
 */
export interface SkillExecutorDeps {
  /** JSON 字段解析；默认 JSON.parse + try/catch fallback。 */
  parseJsonField?: (raw: unknown, fallback: unknown) => unknown
  /** 事件发射器（可选）；用于将测试事件接入 ExecutionBus。 */
  emitEvent?: (event: ExecutionEvent) => void
}

export interface SkillTestResult {
  skillId: string
  skillName: string
  automationLevel: string
  version: string
  status: string
  inputSchemaKeys: number
  outputSchemaKeys: number
  scenarioCount: number
  passed: boolean
}

const defaultParseJsonField = (raw: unknown, fallback: unknown): unknown => {
  if (raw == null) return fallback
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/**
 * 校验技能配置完整性。
 *
 * P1-2 重命名（2026-07-07）：原 executeSkillTest → validateSkillConfig
 * 此函数仅做配置校验（解析 JSON schema + status='active' 检查），不调 LLM。
 * 真实技能执行由 workflow/skill-executor.ts 的 executeSkillNode 负责。
 *
 * 实现：解析 inputSchema / outputSchema / scenarios 字段，
 * 校验技能配置完整性（status === "active"），返回校验结果。
 */
export async function validateSkillConfig(
  input: SkillTestInput,
  deps: SkillExecutorDeps = {},
): Promise<SkillTestResult> {
  const parse = deps.parseJsonField ?? defaultParseJsonField
  const skill = input.skill

  const parsedInput = (parse(skill.inputSchema, {}) ?? {}) as Record<string, unknown>
  const parsedOutput = (parse(skill.outputSchema, {}) ?? {}) as Record<string, unknown>
  const parsedScenarios = (parse(skill.scenarios, []) ?? []) as unknown[]

  const result: SkillTestResult = {
    skillId: skill.id,
    skillName: skill.name,
    automationLevel: skill.automationLevel,
    version: skill.version,
    status: skill.status,
    inputSchemaKeys: Object.keys(parsedInput || {}).length,
    outputSchemaKeys: Object.keys(parsedOutput || {}).length,
    scenarioCount: Array.isArray(parsedScenarios) ? parsedScenarios.length : 0,
    passed: skill.status === 'active',
  }

  // 可选：广播 ExecutionEvent（仅当外部注入了 emitEvent）
  if (deps.emitEvent && input.taskId && input.workflowRunId) {
    const ts = new Date().toISOString()
    deps.emitEvent({
      eventId: `evt-skill-test-${input.taskId}`,
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      runtimeId: 'openclaw-runtime',
      eventType: result.passed ? 'run.completed' : 'run.failed',
      status: result.passed ? 'completed' : 'failed',
      timestamp: ts,
      payload: {
        message: `Skill 配置校验 ${result.passed ? '通过' : '失败'}: ${skill.name}`,
        ...(result as unknown as Record<string, unknown>),
      },
      version: '1.0.0',
    } as ExecutionEvent)
  }

  return result
}

/**
 * @deprecated 已重命名为 validateSkillConfig（P1-2，2026-07-07）。
 * 保留别名仅用于向后兼容，新代码应直接使用 validateSkillConfig。
 */
export const executeSkillTest = validateSkillConfig
