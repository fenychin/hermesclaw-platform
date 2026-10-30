/**
 * ./
 * Hermes Control Kernel — 三域原则第一域
 *
 * 禁止导入规则（在 ESLint 中强制执行）：
 * - 禁止从此包导入任何 React 组件
 * - 禁止直接导入 openclaw-adapter 内部实现
 * - 与 OpenClaw 的通信必须通过 ../event-contracts 的类型
 */

export type { KernelIntent, WorkflowPlan, MemoryScope } from './types'
export { createTaskEnvelope, orchestrate, parseIntent } from './orchestration'
export type { IntentParseInput, IntentParseResult } from './orchestration'
export { memoryRead, memoryWrite, createMemory, updateMemory, deleteMemory, searchMemory, recordAccess, shouldVersion } from './memory'
export type { CreateMemoryInput, UpdateMemoryInput, SearchMemoryOpts, RecordAccessInput } from './memory'
// 注：runHarnessEvaluation / getHarnessStatus 改由 ./handlers/harness-handler 暴露（见下方），
// 此处仅保留 policy 检查导出，避免与 handler 层重复导出。
export { checkPolicy, checkPolicySync, enforceBoundary, enforceAutomationGate } from './policy'
export type {
  PolicyCheckInput,
  PolicyCheckResult,
  PolicyCheckDeps,
  AutomationLevel,
  RiskLevel,
  EnforceBoundaryParams,
  EnforceBoundaryResult,
  EnforceAutomationGateParams,
  EnforceAutomationGateResult,
} from './policy'

// Chat Handler
export { executeChatStream, ChatHandlerError, createSseResponse, hasImageContent, parseMcpToolName, buildMcpToolsDefinition, buildMcpToolsSystemPrompt, buildCapabilityToolsDefinition, buildCapabilityToolsSystemPrompt, CAPABILITY_TOOL_NAMES, CAPABILITY_TOOLS_DEFINITION } from './handlers/chat-handler'
export type { ChatHandlerDeps, ChatInput, SseEnqueue, StreamDeltaCallback, ChatMessageContent, ChatMessageContentPart, McpServerToolManifest, ChatCapabilityCatalog, ChatSkillCapability, ChatConnectorCapability, ChatConnectorAction } from './handlers/chat-handler'

// Task Handler
export { handleQuickTask, TaskHandlerError } from './handlers/task-handler'
export type { TaskHandlerDeps, QuickTaskInput, QuickTaskResult } from './handlers/task-handler'

// Browser Handler (Phase 4：AI 可调用的浏览器工具)
export {
  browserNavigate,
  browserScreenshot,
  browserExtractText,
  browserClick,
  browserInputText,
  browserListInputs,
  browserListClickables,
  browserRunTask,
} from './handlers/browser-handler'
export type {
  BrowserHandlerDeps,
  BrowserAction,
  BrowserNavigateInput,
  BrowserNavigateResult,
  BrowserScreenshotInput,
  BrowserScreenshotResult,
  BrowserExtractTextInput,
  BrowserExtractTextResult,
  BrowserClickInput,
  BrowserClickResult,
  BrowserInputTextInput,
  BrowserInputTextResult,
  BrowserListInputsInput,
  BrowserListInputsResult,
  BrowserInputInfo,
  BrowserListClickablesInput,
  BrowserListClickablesResult,
  BrowserClickableInfo,
  BrowserRunTaskInput,
  BrowserRunTaskResult,
  BrowserRunTaskStep,
} from './handlers/browser-handler'

// Dashboard Handler
// Phase 5 底座剥离：行业 KPI 聚合（getDashboardStats）已迁移至各行业包
// src/handlers/，本包仅保留跨行业通用的平台运行指标聚合。
export { getDashboardOverview } from './handlers/dashboard-handler'
export type { DashboardHandlerDeps, DashboardOverviewInput } from './handlers/dashboard-handler'

// Harness Handler
export { getHarnessStatus, listHarnessProposals, getHarnessProposal, approveHarnessProposal, rejectHarnessProposal, rollbackHarnessProposal, runHarnessEvaluation, getEvolutionLog, generateHarnessProposals, promoteCanaryToActive, startCanary, activateProposal, writeProposalsFromEvaluation } from './handlers/harness-handler'
export type { HarnessHandlerDeps, HarnessStatusInput, HarnessProposalListInput, HarnessProposalGetInput, HarnessApproveInput, HarnessDecisionResult, HarnessEvaluateInput, HarnessEvolutionLogInput, EvaluationResult, EvaluationSignal, EvaluationSeverity, ProposalType, RunHarnessEvaluationDeps, GenerateHarnessProposalsInput, GenerateHarnessProposalsDeps, GenerateHarnessProposalsResult, HarnessProposalStatus, HarnessProposalRiskLevel, CanaryConfig, PromoteCanaryInput, PromoteCanaryResult, StartCanaryInput, ActivateProposalInput, WriteProposalsParams } from './handlers/harness-handler'

// Harness Lifecycle
export { canTransition, computeCanaryMetrics, shouldPromoteCanary, DEFAULT_CANARY_THRESHOLDS } from './harness/lifecycle'
export type { CanaryMetrics, CanaryThresholds } from './harness/lifecycle'

// Workflow Handler
export { listWorkflows, getWorkflow, listWorkflowRuns, getWorkflowRun, cancelWorkflowRun } from './handlers/workflow-handler'
export type { WorkflowHandlerDeps, WorkflowListInput, WorkflowGetInput, WorkflowRunListInput, WorkflowRunGetInput } from './handlers/workflow-handler'

// Workspace Handler
export { listWorkspaceMembers, getWorkspaceSettings, updateWorkspaceSettings } from './handlers/workspace-handler'
export type { WorkspaceHandlerDeps, WorkspaceMembersInput, WorkspaceSettingsInput, WorkspaceSettingsUpdateInput } from './handlers/workspace-handler'

// Agent Handler
export { listAgents, getAgent, createAgent, updateAgent, executeAgent } from './handlers/agent-handler'
export type { AgentHandlerDeps, AgentListInput, AgentCreateInput, AgentUpdateInput, AgentExecuteInput } from './handlers/agent-handler'

// Connector Handler
export { listConnectors, getConnector, createConnector, updateConnector, authorizeConnector } from './handlers/connector-handler'
export type { ConnectorHandlerDeps, ConnectorListInput, ConnectorGetInput, ConnectorCreateInput, ConnectorUpdateInput, ConnectorAuthorizeInput } from './handlers/connector-handler'

// Orchestrator Handler
export { createOrchestratorEnvelope, dispatchOrchestration } from './handlers/orchestrator-handler'
export type {
  OrchestratorHandlerDeps,
  OrchestratorDispatchInput,
  OrchestratorDispatchResult,
  OrchestratorEnvelopeInput,
  OrchestrationRunInput,
  GateCheckInput,
} from './handlers/orchestrator-handler'

// Search — 联网搜索意图路由 + 策略编排（SEARCH-P1-02）
export {
  createSearchIntentRouter,
  createSearchPolicy,
  resolveFailureAction,
  createSearchWorkflowPlanner,
  buildSearchTaskEnvelope,
} from './search'
export type {
  SearchIntent,
  SearchIntentRouter,
  SearchIntentType,
  SearchIntentRouterDeps,
  SearchEntity,
  RouteSearchInput,
  SearchPolicyEngine,
  SearchPolicyResult,
  SearchPolicyDeps,
  FailureAction,
  SearchWorkflowPlanner,
  PlannedWorkflow,
  PlannedExecutionStep,
  ExecutionTier,
  BuildSearchTaskInput,
  // SEARCH-P2-#100：前端一级 mode 类型，让 dispatch-core.ts 能窄化入参
  SearchFrontendPrimary,
  // SEARCH-V3-#C5：研究预算生成器
  BudgetTier,
  ResearchBudgetInput,
  CreateResearchBudgetOptions,
} from './search'

// SEARCH-V3-#C5：研究预算生成器（运行时导出）
export {
  createResearchBudget,
  createBudgetFromIntent,
  resolveBudgetTier,
  BudgetTracker,
} from './search'

// SEARCH-V3-#C5：ResearchBudget 类型从 event-contracts re-export
export type { ResearchBudget } from '../event-contracts'

// SEARCH-V3-#C3：社交媒体意图映射器
export {
  createSocialIntentMapper,
  buildSiteQuery,
  DEFAULT_SOCIAL_PLATFORM_MAPPINGS,
} from './search'
export type {
  SocialCapability,
  SocialAccessMode,
  SocialPlatformMapping,
  SocialIntentResult,
  SocialIntentMapper,
  SocialIntentMapperDeps,
} from './search'

// Budget — 预算判定纯函数（Stage 1 P0 新增）
export {
  checkBudget,
  emptyBudgetUsage,
  type BudgetPolicy,
  type BudgetUsageSnapshot,
  type BudgetDecision,
  type BudgetDegradedReason,
} from './budget'

// PR-3：研究报告工作流（8 节点 + 1 次 rewrite + L3/L4 Approval）
export {
  startResearchWorkflow,
  HermesWorkflowError,
  HermesEvaluatorParseError,
  type ResearchWorkflowDeps,
  type ResearchWorkflowInput,
  type ResearchReportMetadata,
} from './research/workflow'
export {
  validateResearchReport,
  type ValidationReport,
  type ValidateOptions,
} from './research/validator'
export { evaluateResearchReport } from './research/evaluator'
export {
  DEFAULT_GENERIC_RESEARCH_PROFILE,
  getGenericProfile,
  automationLevelToNumber,
  RISK_LEVEL_TO_NUMBER,
  DEPTH_EVIDENCE_HINT,
  COMPOSE_STYLE_HINT,
  isChartDisabled,
  type GenericResearchProfile,
} from './research/generic-profile'
export {
  PROMPT_RESEARCH_PLAN_V1,
  buildResearchPlanPrompt,
  type ResearchPlanPromptInput,
} from './research/prompts/plan'
export {
  PROMPT_RESEARCH_COMPOSE_V2,
  buildResearchComposePrompt,
  type ResearchComposePromptInput,
} from './research/prompts/compose'
export {
  PROMPT_RESEARCH_QUALITY_EVAL_V1,
  buildResearchQualityEvalPrompt,
  type ResearchQualityEvalPromptInput,
} from './research/prompts/eval'
export {
  PROMPT_RESEARCH_REWRITE_V1,
  buildResearchRewritePrompt,
  type ResearchRewritePromptInput,
} from './research/prompts/rewrite'

// PR-4：ResearchReportProfile resolver / registry / version compat
export {
  resolveResearchReportProfile,
  isProfileHermesCompatible,
  buildResolutionKey,
  registerProfile,
  listProfiles,
  getProfile,
  clearResearchProfileCache,
  NOOP_PACK_PROFILE_SOURCE,
  NOOP_SNAPSHOT_SOURCE,
  DEFAULT_CANARY_THRESHOLDS_CONFIG,
  type PackProfileSource,
  type SnapshotSource,
  type ProfileRegistryEntry,
  type ResolveProfileInput,
  type ResolveProfileDeps,
} from './research/profile-registry'

// ─── Phase 2：PackRuntimeContext —— 行业包运行时上下文 ────────────────
// 设计文档：docs/pack-runtime-context-design.md §4
// 行业无关：接口签名零行业参数，行业语义由 packId/skillId 等通用 ID 携带（RT-501 扫描范围）
export { createPackRuntimeContext } from './pack-runtime-context'
export type {
  PackRuntimeContext,
  SkillRegistry,
  PromptRegistry,
  WorkflowRegistry,
  AgentRegistry,
  ConnectorRegistry,
  DashboardRegistry,
  SkillExecutor,
  PromptSection,
  WorkflowHookPoint,
  WorkflowHookHandler,
  WorkflowHookEntry,
  AgentBinding,
  RuntimeDisposerMeta,
} from './pack-runtime-context'
