/**
 * Search 模块公共入口
 *
 * 三域原则第一域：Hermes Control Kernel。
 * 导出搜索意图路由、策略引擎、工作流计划器。
 */

export {
  createSearchIntentRouter,
} from "./search-intent-router"
export type {
  SearchIntent,
  SearchIntentRouter,
  SearchIntentType,
  SearchIntentRouterDeps,
  SearchEntity,
  RouteSearchInput,
} from "./search-intent-router"

export {
  createSearchPolicy,
  resolveFailureAction,
} from "./search-policy"
export type {
  SearchPolicyEngine,
  SearchPolicyResult,
  SearchPolicyDeps,
  FailureAction,
} from "./search-policy"

export {
  createSearchWorkflowPlanner,
  buildSearchTaskEnvelope,
} from "./search-workflow-planner"
export type {
  SearchWorkflowPlanner,
  PlannedWorkflow,
  PlannedExecutionStep,
  ExecutionTier,
  BuildSearchTaskInput,
} from "./search-workflow-planner"

// SEARCH-V3-#C5：研究预算生成器
export {
  createResearchBudget,
  createBudgetFromIntent,
  resolveBudgetTier,
  BudgetTracker,
} from "./research-budget"
export type {
  ResearchBudgetInput,
  BudgetTier,
  CreateResearchBudgetOptions,
} from "./research-budget"

// SEARCH-V3-#C3：社交媒体意图映射器
export {
  createSocialIntentMapper,
  buildSiteQuery,
  DEFAULT_SOCIAL_PLATFORM_MAPPINGS,
} from "./social-intent-mapper"
export type {
  SocialCapability,
  SocialAccessMode,
  SocialPlatformMapping,
  SocialIntentResult,
  SocialIntentMapper,
  SocialIntentMapperDeps,
} from "./social-intent-mapper"

// SEARCH-P2-#100：前端一级 mode 类型从 event-contracts re-export
//   zod schema（SearchFrontendPrimarySchema）由 event-contracts 拥有，
//   hermes-kernel 只暴露 type 即可（避免双源定义）。
export type { SearchFrontendPrimary } from "@hermesclaw/event-contracts"