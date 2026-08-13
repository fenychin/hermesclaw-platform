/**
 * @hermesclaw/event-contracts — ScenarioPack 合约
 *
 * 三域归属：共享契约层（Industry Pack schema / runtime-readable contract）
 *
 * ScenarioPack 是 Industry Pack 内的一等公民资产。它代表"受邀测试用户将体验
 * 哪个行业场景"，并提供该场景的完整运行时契约：
 *   - 入口点（workflow / skill / dashboard）
 *   - 所需工作流 / 技能 / Agent 依赖
 *   - 默认风险级别与自动化级别
 *   - Token 策略（可进一步收紧 BudgetPolicy，不可放宽）
 *
 * 设计原则：
 *   - ScenarioPack 属于 Industry Pack 资产，不属于 Hermes 核心内置规则
 *   - scenarioId 必须能被 InviteCampaign.targetScenarioIds 引用
 *   - workflowTemplateId 必须可解析到已安装且兼容的 Industry Pack workflow
 *   - allowedSkillIds、allowedConnectorIds 必须在已安装 pack capability 内校验
 *   - inputSchema 必须作为受控用户输入的唯一来源
 *   - displaySchema 必须为前端 UI projection，不由前端硬编码步骤
 *   - tokenPolicy 只能进一步收紧 BudgetPolicy，不得放宽
 *   - riskLevel、automationLevel 参与 Hermes policy 与 ApprovalCheckpoint 决策
 *
 * 详见 plan 文件 §5 与 §6。
 */

import { z } from "zod"

// ─── 基础工具（与 invite.ts 保持一致的内部实现，不对外导出）────────────────

const IdSchema = z.string().min(1)
const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+$/)

// ─── ScenarioPack 入口点类型 ──────────────────────────────────────────────

/** 场景入口点类型 */
export const ScenarioEntrypointSchema = z.enum([
  "workflow",  // 入口点是一个 DAG 工作流
  "skill",     // 入口点是一个技能
  "dashboard", // 入口点是一个仪表盘
])
export type ScenarioEntrypoint = z.infer<typeof ScenarioEntrypointSchema>

// ─── ScenarioPack 版本标识 ───────────────────────────────────────────────

/** ScenarioPack 的三元组标识 */
export const ScenarioPackVersionSchema = z.object({
  packId: IdSchema,
  scenarioId: IdSchema,
  version: SemverSchema,
})
export type ScenarioPackVersion = z.infer<typeof ScenarioPackVersionSchema>

// ─── 风险 / 自动化级别（与 shared.ts 中一致，此处内联以保持文件自包含）─────

/** 场景风险级别 */
export const ScenarioRiskLevelSchema = z.enum([
  "low",
  "medium",
  "high",
  "critical",
])
export type ScenarioRiskLevel = z.infer<typeof ScenarioRiskLevelSchema>

/** 场景默认自动化级别 */
export const ScenarioAutomationLevelSchema = z.enum(["L1", "L2", "L3", "L4"])
export type ScenarioAutomationLevel = z.infer<
  typeof ScenarioAutomationLevelSchema
>

// ─── 步骤展示 schema（前端 UI projection）──────────────────────────────────

/** 单个步骤的展示描述 */
export const ScenarioStepDisplaySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(""),
  order: z.number().int().nonnegative(),
})
export type ScenarioStepDisplay = z.infer<typeof ScenarioStepDisplaySchema>

// ─── Token 策略 ───────────────────────────────────────────────────────────

/**
 * 场景级 Token 策略。
 *
 * 约束：只能进一步收紧 BudgetPolicy，不得放宽。
 * - maxRealLlmCalls 不得 > BudgetPolicy.dailyRealLlmCallQuota
 * - allowedLlmNodeIds 必须是 BudgetPolicy.llmNodeWhitelist 的子集
 * - contextBudget 不得 > BudgetPolicy 的对应值（如有）
 */
export const ScenarioTokenPolicySchema = z.object({
  maxRealLlmCalls: z.number().int().nonnegative(),
  allowedLlmNodeIds: z.array(z.string()).default([]),
  contextBudget: z.number().int().positive().optional(),
})
export type ScenarioTokenPolicy = z.infer<typeof ScenarioTokenPolicySchema>

// ─── ScenarioPack 主 schema ───────────────────────────────────────────────

/**
 * ScenarioPack 完整运行时契约。
 *
 * 该 schema 用于：
 *   - Industry Pack SDK 加载 scenario.yaml 并校验
 *   - Campaign 创建/激活时的合法性校验
 *   - Onboarding 启动时的输入表单生成
 *   - 前端 UI projection（步骤展示、风险提示等）
 */
export const ScenarioPackSchema = z.object({
  // ── 身份 ──
  packId: IdSchema,
  scenarioId: IdSchema,
  version: SemverSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(""),

  // ── 入口点 ──
  /** 入口点类型 */
  entrypoint: ScenarioEntrypointSchema,
  /** 入口点 ID（workflow / skill / dashboard 的 ID，必须在 pack manifest directory 中声明） */
  entrypointId: IdSchema,

  // ── 依赖（该场景所需的所有 pack 资产） ──
  requiredWorkflows: z.array(IdSchema).default([]),
  requiredSkills: z.array(IdSchema).default([]),
  requiredAgents: z.array(IdSchema).default([]),

  // ── 兼容性 ──
  /** 场景的最低 Engine 版本 */
  minEngineVersion: SemverSchema.default("1.0.0"),

  // ── 默认策略 ──
  automationLevel: ScenarioAutomationLevelSchema.default("L2"),
  riskLevel: ScenarioRiskLevelSchema.default("medium"),
  /** 是否要求场景入口本身就需要审批 */
  requiresApproval: z.boolean().default(false),

  // ── Token 策略（默认为无限制，由 BudgetPolicy 接管） ──
  tokenPolicy: ScenarioTokenPolicySchema.default({
    maxRealLlmCalls: 0,
    allowedLlmNodeIds: [],
  }),

  // ── 输入与展示 ──
  /** 受控用户输入 schema（JSON Schema-compatible object） */
  inputSchema: z.record(z.string(), z.unknown()),
  /** 前端 UI projection */
  displaySchema: z.object({
    title: z.string().min(1),
    summary: z.string().min(1),
    steps: z.array(ScenarioStepDisplaySchema).min(1),
  }),

  // ── 评估 schema（可选） ──
  evaluationSchema: z.record(z.string(), z.unknown()).default({}),

  // ── 元数据 ──
  tags: z.array(z.string()).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type ScenarioPack = z.infer<typeof ScenarioPackSchema>

// ─── 解析结果 ────────────────────────────────────────────────────────────

/**
 * ScenarioPack 解析结果。
 *
 * 由 resolveScenarioPack() 返回，包含校验状态和解析出的具体资产 ID。
 * resolved=false 时 errors 非空；resolved=true 时至少 resolvedWorkflowId 非空。
 */
export const ScenarioPackResolutionSchema = z.object({
  resolved: z.boolean(),
  scenario: ScenarioPackSchema.optional(),
  errors: z.array(z.string()).default([]),
  /** 解析出的入口点 workflow ID（仅 resolved=true 时有值） */
  resolvedWorkflowId: z.string().optional(),
  /** 解析出的所有必需 skill ID 列表 */
  resolvedSkillIds: z.array(IdSchema).default([]),
  /** 解析出的所有必需 agent ID 列表 */
  resolvedAgentIds: z.array(IdSchema).default([]),
})
export type ScenarioPackResolution = z.infer<
  typeof ScenarioPackResolutionSchema
>
