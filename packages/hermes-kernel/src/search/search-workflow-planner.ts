/**
 * Search Workflow Planner — 搜索工作流计划生成器
 *
 * 三域原则第一域：Hermes Control Kernel。
 * 将 SearchIntent + SearchPolicyResult 转换为 SearchExecutionPlan，
 * 定义 L0/L1/L2/L3 执行序列，每一层对应真实 OpenClaw 动作。
 */

import type {
  BrowserSessionProfile,
  SearchEngineType,
  SearchExecutionPlan,
  SearchRiskLevel,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import { SEARCH_CONTRACT_VERSION, ApprovalStatusSchema } from "@hermesclaw/event-contracts"
import type { SearchIntent } from "./search-intent-router"
import type { SearchPolicyResult } from "./search-policy"

export type ExecutionTier = "L0" | "L1" | "L2" | "L3"

export interface PlannedExecutionStep {
  tier: ExecutionTier
  /** OpenClaw 中的引擎 ID，与 search-runtime.ts 中的映射一致 */
  engineId:
    | "static-fast-path"
    | "playwright-stealth"
    | "patchright"
    | "captcha-handoff"
  /** 步骤 ID */
  stepId: string
  /** 步骤说明（去行业化） */
  description: string
}

export interface PlannedWorkflow {
  plan: SearchExecutionPlan
  steps: PlannedExecutionStep[]
}

export interface SearchWorkflowPlanner {
  plan(intent: SearchIntent, policy: SearchPolicyResult): PlannedWorkflow
}

export interface BuildSearchTaskInput {
  intent: SearchIntent
  policy: SearchPolicyResult
  workflowRunId: string
  traceId: string
  workspaceId: string
  industryId: string
  agentId: string
  policySnapshotVersion?: string
  browserSessionProfile?: BrowserSessionProfile
}

export function createSearchWorkflowPlanner(): SearchWorkflowPlanner {
  return {
    plan(intent, policy) {
      const steps: PlannedExecutionStep[] = []
      const enginePriority: SearchEngineType[] = [...policy.enginePreference]

      // L0: 静态快速路径 — 适用于 direct URL 抓取或低风险场景
      const allowL0 = !policy.requiresBrowser && intent.type !== "social_footprint_search"
      if (allowL0) {
        steps.push({
          tier: "L0",
          engineId: "static-fast-path",
          stepId: `step-${steps.length + 1}-static`,
          description: "静态 HTML fast path：fetch 目标 URL，不启动浏览器",
        })
      }

      // L1: playwright-stealth — 常规浏览器渲染
      steps.push({
        tier: "L1",
        engineId: "playwright-stealth",
        stepId: `step-${steps.length + 1}-stealth`,
        description: policy.requiresBrowser
          ? "启动浏览器渲染并提取结构化结果"
          : "浏览器兜底（仅在 L0 失败时触发）",
      })

      // L2: patchright — anti-bot 降级
      if (policy.allowFallback) {
        steps.push({
          tier: "L2",
          engineId: "patchright",
          stepId: `step-${steps.length + 1}-patchright`,
          description: "L1 触发 anti-bot 时降级到 patchright",
        })
      }

      // L3: 人工接管 — 仅当需要登录态或风险等级达到 high
      const requireHandoff =
        policy.requiresAuthProfile ||
        policy.riskLevel === "L3_high" ||
        policy.riskLevel === "L4_critical"
      if (requireHandoff) {
        steps.push({
          tier: "L3",
          engineId: "captcha-handoff",
          stepId: `step-${steps.length + 1}-handoff`,
          description: policy.requiresAuthProfile
            ? "登录态/captcha 挑战，进入人工接管"
            : "高风险场景下的人工介入兜底",
        })
      }

      const plan: SearchExecutionPlan = {
        stepIds: steps.map((s) => s.stepId),
        enginePriority,
        requiresBrowser: policy.requiresBrowser,
        requiresApproval: policy.requiresApproval,
        timeoutMs: policy.timeoutMs,
        allowFallback: policy.allowFallback,
      }

      return { plan, steps }
    },
  }
}

/**
 * 从计划阶段构造派发给 OpenClaw 的 SearchTaskEnvelope。
 * 上层负责填入 taskId、idempotencyKey；这里只完成结构化映射。
 */
export function buildSearchTaskEnvelope(input: BuildSearchTaskInput): SearchTaskEnvelope {
  const planner = createSearchWorkflowPlanner()
  const { plan, steps } = planner.plan(input.intent, input.policy)

  const riskLevel: SearchRiskLevel = input.policy.riskLevel

  const task: SearchTaskEnvelope = {
    taskId: "",
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    // SEARCH-P2-#100：把 frontendPrimary 装进 envelope，让 OpenClaw 与 audit 可见
    frontendPrimary: input.intent.frontendPrimary,
    target: {
      query: input.intent.query,
      allowedDomains: input.intent.allowedDomains,
      blockedDomains: input.intent.blockedDomains,
      maxResults: input.intent.maxResults,
      depth: input.intent.depth,
    },
    plan,
    browserSessionProfile: input.browserSessionProfile,
    approvalStatus: ApprovalStatusSchema.parse(input.policy.requiresApproval ? "pending" : "approved"),
    riskLevel,
    engineType: input.policy.enginePreference[0] ?? "general",
    version: SEARCH_CONTRACT_VERSION,
  }

  // 备注：industryId / agentId / workspaceId 由上游 TaskEnvelope 携带，
  // 此处不重复声明（SearchTaskEnvelope 契约不包含这些字段）。
  void input.industryId
  void input.agentId
  void input.workspaceId
  void input.policySnapshotVersion
  void steps

  return task
}