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

// SEARCH-P2-#100：前端一级 mode 类型从 event-contracts re-export
//   zod schema（SearchFrontendPrimarySchema）由 event-contracts 拥有，
//   hermes-kernel 只暴露 type 即可（避免双源定义）。
export type { SearchFrontendPrimary } from "@hermesclaw/event-contracts"