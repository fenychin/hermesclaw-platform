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