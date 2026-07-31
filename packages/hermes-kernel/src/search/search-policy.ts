/**
 * Search Policy — 搜索策略引擎
 *
 * 三域原则第一域：Hermes Control Kernel。
 * 根据 SearchIntent 输出风险等级、审批要求、认证要求、引擎偏好、重试次数。
 * 不执行任何浏览器/HTTP 操作。
 */

import type {
  SearchEngineType,
  SearchFailureReason,
  SearchFrontendPrimary,
  ResearchBudget,
  SearchRiskLevel,
} from "@hermesclaw/event-contracts"
import type { SearchIntent, SearchIntentType } from "./search-intent-router"
import { createResearchBudget } from "./research-budget"

export interface SearchPolicyResult {
  /** 搜索风险等级 */
  riskLevel: SearchRiskLevel
  /** 是否需要人工审批 */
  requiresApproval: boolean
  /** 是否需要认证/登录态 */
  requiresAuthProfile: boolean
  /** 引擎偏好顺序 */
  enginePreference: SearchEngineType[]
  /** 最大重试次数 */
  maxRetries: number
  /** 是否允许引擎降级 */
  allowFallback: boolean
  /** 是否需要浏览器渲染 */
  requiresBrowser: boolean
  /** 单次超时毫秒 */
  timeoutMs: number
  /** 研究预算（SEARCH-V3-#C5，deep_research/高复杂场景注入） */
  budget?: ResearchBudget
}

export interface SearchPolicyEngine {
  evaluate(intent: SearchIntent): SearchPolicyResult
}

export interface SearchPolicyDeps {
  /** 租户默认最大自动化等级 L1-L4 */
  workspaceMaxAutomationLevel?: "L1" | "L2" | "L3" | "L4"
  /** 是否强制启用审批（如法律合规模式） */
  forceApproval?: boolean
}

const INTENT_RISK_MAP: Record<SearchIntentType, SearchRiskLevel> = {
  direct_url_fetch: "L1_low",
  official_website_validation: "L1_low",
  company_discovery: "L2_medium",
  industry_research: "L2_medium",
  social_footprint_search: "L3_high",
}

const INTENT_ENGINE_MAP: Record<SearchIntentType, SearchEngineType[]> = {
  direct_url_fetch: ["general"],
  official_website_validation: ["general"],
  company_discovery: ["general", "social"],
  industry_research: ["general", "news", "academic"],
  social_footprint_search: ["social", "general"],
}

// 阿里云国内环境下 Google 不可直连，行业/公司搜索改为先跑 static HTTP 抓取（L0），
// 仅在 L0 判定失败（拦截页/低质量）时才降级到 Playwright（L1/L2），避免默认强制浏览器导致 30s 超时。
const INTENT_BROWSER_MAP: Record<SearchIntentType, boolean> = {
  direct_url_fetch: false,
  official_website_validation: false,
  company_discovery: false,
  industry_research: false,
  social_footprint_search: true,
}

/**
 * SEARCH-P2-#100：前端一级 mode → 引擎偏好 override。
 * - null 表示沿用 INTENT_ENGINE_MAP（兼容既有逻辑）
 * - 非 null 直接覆盖 enginePreference
 */
const PRIMARY_ENGINE_EXPAND: Record<SearchFrontendPrimary, SearchEngineType[] | null> = {
  search: null,
  deep_research: ["general", "academic", "news", "social"],
  model_committee: ["general", "academic", "news"],
  step_by_step: ["general"],
}

/**
 * SEARCH-P2-#100：前端一级 mode → 风险等级档位提升。
 * model_committee 为 premium 通道，强制升 1 档（与 intent 既有风险无关）。
 */
const PRIMARY_RISK_BUMP: Record<SearchFrontendPrimary, number> = {
  search: 0,
  deep_research: 0,
  model_committee: 1,
  step_by_step: 0,
}

/** SEARCH-P2-#100：premium primary（仅 model_committee）是否强制审批。 */
const PRIMARY_REQUIRES_APPROVAL: Record<SearchFrontendPrimary, boolean> = {
  search: false,
  deep_research: false,
  model_committee: true,
  step_by_step: false,
}

export function createSearchPolicy(deps: SearchPolicyDeps = {}): SearchPolicyEngine {
  return {
    evaluate(intent) {
      const baseRisk = INTENT_RISK_MAP[intent.type]
      const requiresAuthProfile = intent.type === "social_footprint_search"
      const requiresBrowser = INTENT_BROWSER_MAP[intent.type]

      // SEARCH-P2-#100：frontendPrimary 在 evaluate 入口读取，避免后续顺序依赖
      const frontendPrimary: SearchFrontendPrimary = intent.frontendPrimary ?? "search"

      // 风险等级提升规则
      let riskLevel = baseRisk
      if (requiresAuthProfile) {
        riskLevel = "L3_high"
      }
      if (intent.depth === "deep") {
        riskLevel = bumpRisk(riskLevel)
      }
      // SEARCH-P2-#100：premium primary (model_committee) 升一档
      const primaryBump = PRIMARY_RISK_BUMP[frontendPrimary]
      if (primaryBump > 0) {
        riskLevel = bumpRiskNTimes(riskLevel, primaryBump)
      }

      // 审批规则：仅 L4_critical、需认证（HTTPS 登录态）、强制审批模式、premium primary 需要审批
      // L3_high 不再强制审批（避免普通搜索反复中断用户体验）
      const requiresApproval =
        deps.forceApproval === true ||
        riskLevel === "L4_critical" ||
        requiresAuthProfile ||
        PRIMARY_REQUIRES_APPROVAL[frontendPrimary]

      // 根据工作区自动化等级调整
      const effectiveApproval = adjustForAutomationLevel(requiresApproval, deps.workspaceMaxAutomationLevel)
      const effectiveRisk = deps.workspaceMaxAutomationLevel === "L1" ? "L1_low" : riskLevel

      // SEARCH-P2-#100：enginePreference override
      const enginePreference =
        PRIMARY_ENGINE_EXPAND[frontendPrimary] ?? INTENT_ENGINE_MAP[intent.type]

      // SEARCH-V3-#C5：为 deep_research / model_committee / 任意 depth=deep 注入研究预算
      const needsBudget =
        frontendPrimary === "deep_research" ||
        frontendPrimary === "model_committee" ||
        intent.depth === "deep"
      const budget = needsBudget
        ? createResearchBudget({
            intentType: intent.type,
            frontendPrimary,
            depth: intent.depth,
          })
        : undefined

      return {
        riskLevel: effectiveRisk,
        requiresApproval: effectiveApproval,
        requiresAuthProfile,
        enginePreference,
        maxRetries: intent.depth === "deep" ? 5 : 3,
        allowFallback: intent.type !== "direct_url_fetch",
        requiresBrowser,
        timeoutMs: intent.depth === "deep" ? 60_000 : 30_000,
        budget,
      }
    },
  }
}

function bumpRisk(risk: SearchRiskLevel): SearchRiskLevel {
  const order: SearchRiskLevel[] = ["L1_low", "L2_medium", "L3_high", "L4_critical"]
  const idx = order.indexOf(risk)
  return order[Math.min(idx + 1, order.length - 1)]
}

/** SEARCH-P2-#100：连续 bump 多次，用于 model_committee 等需要升多档的场景。 */
function bumpRiskNTimes(risk: SearchRiskLevel, times: number): SearchRiskLevel {
  let cur = risk
  for (let i = 0; i < times; i += 1) {
    cur = bumpRisk(cur)
  }
  return cur
}

function adjustForAutomationLevel(requiresApproval: boolean, level?: string): boolean {
  if (level === "L4") return false
  if (level === "L1") return true
  return requiresApproval
}

/**
 * OpenClaw 失败原因 → Hermes 降级/重试规则。
 * 返回动作指令，由上层调用方执行。
 */
export function resolveFailureAction(
  failureReason: SearchFailureReason,
  currentRetries: number,
  maxRetries: number,
): FailureAction {
  switch (failureReason) {
    case "engine_unavailable":
      return { action: "retry_with_next_engine", delayMs: 0 }
    case "rate_limited":
      return { action: "retry_with_backoff", delayMs: Math.min(2_000 * 2 ** currentRetries, 30_000) }
    case "authentication_failed":
      return { action: "request_auth_profile", delayMs: 0 }
    case "browser_session_lost":
      return { action: "retry_with_new_session", delayMs: 0 }
    case "timeout":
      return currentRetries < maxRetries
        ? { action: "retry", delayMs: 1_000 }
        : { action: "fail", delayMs: 0 }
    case "network_error":
      return currentRetries < maxRetries
        ? { action: "retry", delayMs: 1_000 }
        : { action: "fail", delayMs: 0 }
    case "parse_failed":
      return { action: "retry_with_next_engine", delayMs: 0 }
    case "approval_denied":
      return { action: "fail", delayMs: 0 }
    case "cancelled_by_user":
      return { action: "cancel", delayMs: 0 }
    case "query_rejected":
    case "content_policy_violation":
      return { action: "fail", delayMs: 0 }
    case "screenshot_failed":
      return { action: "retry", delayMs: 500 }
    default:
      return { action: "fail", delayMs: 0 }
  }
}

export interface FailureAction {
  action:
    | "retry"
    | "retry_with_next_engine"
    | "retry_with_backoff"
    | "retry_with_new_session"
    | "request_auth_profile"
    | "fail"
    | "cancel"
  delayMs: number
}
