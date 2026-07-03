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
  SearchRiskLevel,
} from "@hermesclaw/event-contracts"
import type { SearchIntent, SearchIntentType } from "./search-intent-router"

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

const INTENT_BROWSER_MAP: Record<SearchIntentType, boolean> = {
  direct_url_fetch: false,
  official_website_validation: true,
  company_discovery: true,
  industry_research: true,
  social_footprint_search: true,
}

export function createSearchPolicy(deps: SearchPolicyDeps = {}): SearchPolicyEngine {
  return {
    evaluate(intent) {
      const baseRisk = INTENT_RISK_MAP[intent.type]
      const requiresAuthProfile = intent.type === "social_footprint_search"
      const requiresBrowser = INTENT_BROWSER_MAP[intent.type]

      // 风险等级提升规则
      let riskLevel = baseRisk
      if (requiresAuthProfile) {
        riskLevel = "L3_high"
      }
      if (intent.depth === "deep") {
        riskLevel = bumpRisk(riskLevel)
      }

      // 审批规则：高风险、需认证、或强制审批模式
      const requiresApproval =
        deps.forceApproval === true ||
        riskLevel === "L3_high" ||
        riskLevel === "L4_critical" ||
        requiresAuthProfile

      // 根据工作区自动化等级调整
      const effectiveApproval = adjustForAutomationLevel(requiresApproval, deps.workspaceMaxAutomationLevel)
      const effectiveRisk = deps.workspaceMaxAutomationLevel === "L1" ? "L1_low" : riskLevel

      return {
        riskLevel: effectiveRisk,
        requiresApproval: effectiveApproval,
        requiresAuthProfile,
        enginePreference: INTENT_ENGINE_MAP[intent.type],
        maxRetries: intent.depth === "deep" ? 5 : 3,
        allowFallback: intent.type !== "direct_url_fetch",
        requiresBrowser,
        timeoutMs: intent.depth === "deep" ? 60_000 : 30_000,
      }
    },
  }
}

function bumpRisk(risk: SearchRiskLevel): SearchRiskLevel {
  const order: SearchRiskLevel[] = ["L1_low", "L2_medium", "L3_high", "L4_critical"]
  const idx = order.indexOf(risk)
  return order[Math.min(idx + 1, order.length - 1)]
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
