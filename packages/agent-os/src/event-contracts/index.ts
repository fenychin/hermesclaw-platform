/**
 * 契约层统一导出（packages/event-contracts）
 *
 * 落地 CLAUDE.md §2.2 Contract-First 与 §7 Schema 设计规则：
 * - 所有跨域契约对象（Hermes / OpenClaw / Industry Pack 三域共有）以 zod 单源定义
 * - 类型一律 `z.infer`，禁止手写重复 interface
 * - 每个契约文件内包含生产代码
 *
 * 对应 AGENTS.md §3.1 核心契约对象：
 *   TaskEnvelope / ExecutionEvent / ActionReceipt / ExecutionSummary /
 *   CapabilityRegistration / ConnectorLease / HumanApprovalCheckpoint
 *
 * ★ 此文件不允许 import `src/lib/server/*` 或 `@/` 别名 ———
 *   它是所有域的共享底层，必须保持零上下文依赖。
 */

// 公共枚举 / 常量 / 基础 schema
export {
  CONTRACT_VERSION,
  VersionSchema,
  VersionRangeSchema,
  TimestampSchema,
  IdSchema,
  PayloadSchema,
  typedPayload,
  AutomationLevelSchema,
  RiskLevelSchema,
  EventTypeSchema,
  ExecutionStatusSchema,
  // P2 类型化 Payload（按 eventType discriminatedUnion）
  RunPayloadSchema,
  SessionPayloadSchema,
  ToolCallPayloadSchema,
  ApprovalPayloadSchema,
  ArtifactPayloadSchema,
  TypedExecutionEventSchema,
} from "./shared"
export type {
  AutomationLevel,
  RiskLevel,
  EventType,
  ExecutionStatus,
  Payload,
  VersionRange,
  RunPayload,
  SessionPayload,
  ToolCallPayload,
  ApprovalPayload,
  ArtifactPayload,
  TypedExecutionEvent,
} from "./shared"

// ORRIX OS 版本口径与包兼容（B2）
export {
  OS_API_VERSION,
  OS_VERSION,
  OS_VERSION_CONTRACT_VERSION,
  PackCompatibilitySourceSchema,
  PackOsCompatibilitySchema,
  compareSemver,
  isSemver,
  isVersionInRange,
  resolvePackOsRange,
  checkPackOsCompatibility,
} from "./os-version"
export type {
  PackCompatibilitySource,
  PackOsCompatibility,
  PackOsCompatibilityResult,
} from "./os-version"

// API 错误契约（B2）
export {
  API_ERROR_CONTRACT_VERSION,
  ApiErrorCodeSchema,
  ApiErrorSchema,
  API_ERROR_HTTP_STATUS,
  createApiError,
} from "./api-error"
export type { ApiErrorCode, ApiError } from "./api-error"

// 可靠性契约：Outbox / Idempotency / DeadLetter（B2）
export {
  RELIABILITY_CONTRACT_VERSION,
  OutboxStatusSchema,
  OperationOutboxRecordSchema,
  IdempotencyStatusSchema,
  IdempotencyKeyRecordSchema,
  DeadLetterStatusSchema,
  DeadLetterJobSchema,
} from "./reliability"
export type {
  OutboxStatus,
  OperationOutboxRecord,
  IdempotencyStatus,
  IdempotencyKeyRecord,
  DeadLetterStatus,
  DeadLetterJob,
} from "./reliability"

// Pack Runtime 契约（B3.1）
export {
  PACK_RUNTIME_CONTRACT_VERSION,
  PackOperationDeclarationSchema,
  PackSchemaColumnTypeSchema,
  PackSchemaColumnSchema,
  PackSchemaDeclarationSchema,
} from "./pack-runtime"
export type {
  PackOperationDeclaration,
  PackSchemaColumnType,
  PackSchemaColumn,
  PackSchemaDeclaration,
  PackRuntimeLlmService,
  PackRuntimeAuditService,
  PackRuntimeConnectorService,
  PackRuntimeMemoryService,
  PackRuntimeArtifactService,
  PackRuntimeServices,
  PackRuntimeContext,
  PackOperationHandler,
  PackRuntimeModule,
  PackOperationLevel,
} from "./pack-runtime"

// TaskEnvelope
export { TaskEnvelopeSchema, TASK_ENVELOPE_VERSION, createTaskEnvelope } from "./task-envelope"
export type { TaskEnvelope } from "./task-envelope"

// ExecutionEvent
export { ExecutionEventSchema, EXECUTION_EVENT_VERSION } from "./execution-event"
export type { ExecutionEvent } from "./execution-event"

// ActionReceipt
export {
  ActionReceiptSchema,
  ReceiptOutcomeSchema,
  LlmResponseSchema,
  ACTION_RECEIPT_VERSION,
  isHighRiskWithoutReceipt,
  generateReceiptHash,
} from "./action-receipt"
export type { ActionReceipt, ReceiptOutcome, LlmResponse } from "./action-receipt"

// ExecutionSummary
export {
  ExecutionSummarySchema,
  FinalStatusSchema,
  EXECUTION_SUMMARY_VERSION,
} from "./execution-summary"
export type { ExecutionSummary, FinalStatus } from "./execution-summary"

// CapabilityRegistration
export {
  CapabilityRegistrationSchema,
  CAPABILITY_REGISTRATION_VERSION,
  CapabilityTypeSchema,
  CapabilityStatusSchema,
  HealthStatusSchema,
  CapabilityDescriptorSchema,
  ResolvedCapabilitySchema,
} from "./capability-registration"
export type {
  CapabilityRegistration,
  CapabilityType,
  CapabilityStatus,
  HealthStatus,
  CapabilityDescriptor,
  ResolvedCapability,
} from "./capability-registration"

// ConnectorLease
export {
  ConnectorLeaseSchema,
  LeaseStatusSchema,
  CONNECTOR_LEASE_VERSION,
  // M11.2 #1: ConnectorExecuteInput discriminated union（按 category 分支）
  ConnectorCategorySchema,
  HttpConnectorInputSchema,
  ImConnectorInputSchema,
  ScraperConnectorInputSchema,
  CodeExecutorInputSchema,
  ConnectorExecuteInputSchema,
  GenericConnectorInputSchema,
} from "./connector-lease"
export type {
  ConnectorLease,
  LeaseStatus,
  ConnectorCategory,
  HttpConnectorInput,
  ImConnectorInput,
  ScraperConnectorInput,
  CodeExecutorInput,
  ConnectorExecuteInput,
  GenericConnectorInput,
} from "./connector-lease"

// HumanApprovalCheckpoint
export {
  HumanApprovalCheckpointSchema,
  ApprovalStatusSchema,
  ApprovalDecisionSchema,
  ApprovalChecklistItemSchema,
  ApprovalTriggerReason,
  ApprovalTriggerReasonSchema,
  HUMAN_APPROVAL_CHECKPOINT_VERSION,
  isCheckpointExpired,
} from "./human-approval-checkpoint"
export type {
  HumanApprovalCheckpoint,
  ApprovalStatus,
  ApprovalDecision,
  ApprovalChecklistItem,
} from "./human-approval-checkpoint"

// HarnessProposal
export {
  HarnessProposalSchema,
  ProposalStatusSchema,
  TargetComponentSchema,
  HARNESS_PROPOSAL_VERSION,
  HarnessEvaluateSchema,
  HarnessProposalCreateSchema,
  HarnessProposalUpdateSchema,
  HarnessSpecGenerateSchema,
  ProposalTriggerReason,
  ProposalTriggerReasonSchema,
} from "./harness-proposal"
export type {
  HarnessProposal,
  ProposalStatus,
  TargetComponent,
} from "./harness-proposal"

// HarnessBundle
export {
  HarnessBundleSchema,
  WorkflowTemplateSchema,
  AgentPolicySchema,
  SkillBindingSchema,
  ContextPolicySchema,
  MemoryPolicySchema,
  ConnectorPolicySchema,
  EvalRuleSetSchema,
  HARNESS_BUNDLE_VERSION,
} from "./harness-bundle"
export type {
  HarnessBundle,
  WorkflowTemplate,
  AgentPolicy,
  SkillBinding,
  ContextPolicy,
  MemoryPolicy,
  ConnectorPolicy,
  EvalRuleSet,
} from "./harness-bundle"

// IndustryManifest
export {
  IndustryManifestSchema,
  IndustryDirectorySchema,
  MigrationRuleSchema,
  RuntimeModuleDeclarationSchema,
  INDUSTRY_MANIFEST_VERSION,
} from "./industry-manifest"
export type {
  IndustryManifest,
  IndustryDirectory,
  MigrationRule,
  RuntimeModuleDeclaration,
} from "./industry-manifest"

// PackRuntimeEffect（Phase 2 — Pack Runtime Context 双轨执行契约，v0.1-draft）
export {
  PACK_RUNTIME_EFFECT_VERSION,
  PackRuntimeEffectTypeSchema,
  PackRuntimeEffectSchema,
  RegisterSkillExecutorEffectSchema,
  RegisterPromptSectionEffectSchema,
  RegisterDashboardEffectSchema,
  RegisterWorkflowHookEffectSchema,
  RegisterAgentBindingEffectSchema,
  RuntimeDisposerMetaSchema,
  validateRuntimeEffects,
} from "./pack-runtime-effect"
export type {
  PackRuntimeEffectType,
  PackRuntimeEffect,
  RegisterSkillExecutorEffect,
  RegisterPromptSectionEffect,
  RegisterDashboardEffect,
  RegisterWorkflowHookEffect,
  RegisterAgentBindingEffect,
  RuntimeDisposerMeta,
} from "./pack-runtime-effect"

// EvolutionProposal
export {
  EvolutionProposalSchema,
  EVOLUTION_PROPOSAL_VERSION,
} from "./evolution-proposal"
export type { EvolutionProposal } from "./evolution-proposal"

// EvaluationReport
export {
  EvaluationReportSchema,
  HarnessMetricsSchema,
  EvaluationTriggerSchema,
  AnalysisTraceSchema,
  ProposalSummarySchema,
  EvaluationReportTypeSchema,
  ScorecardDimensionSchema,
  ScorecardDimensionStatusSchema,
  EVALUATION_REPORT_VERSION,
} from "./evaluation-report"
export type {
  EvaluationReport,
  HarnessMetrics,
  EvaluationTrigger,
  AnalysisTrace,
  ProposalSummary,
  EvaluationReportType,
  ScorecardDimension,
  ScorecardDimensionStatus,
} from "./evaluation-report"

// Task payloads
export {
  SkillPayloadSchema,
  GenericPayloadSchema,
  TypedTaskInputSchema,
} from "./task-payloads"
export type {
  SkillPayload,
  GenericPayload,
  TypedTaskInput,
  IndustryPayloadRegistry,
} from "./task-payloads"

// domain-boundary
export * from "./domain-boundary"

// agent-message
export * from "./agent-message"

// orchestration-session
export * from "./orchestration-session"

// reasoning-trace
export * from "./reasoning-trace"

// schema-registry
export type {
  ApprovalCheckpoint,
  WorkflowRunStartedEvent,
  WorkflowRunCompletedEvent,
  RollbackTriggeredEvent,
  CanaryAbortedEvent,
} from "./schema-registry"

// industry-pack-manifest
export * from "./industry-pack-manifest"

// industry-intel-snapshot (Phase 0 — V2 门户升级专项)
export {
  IndustryIntelSnapshotSchema,
  RadarDimensionSchema,
  SignalItemSchema,
  INDUSTRY_INTEL_SNAPSHOT_VERSION,
} from "./industry-intel-snapshot"
export type {
  IndustryIntelSnapshot,
  RadarDimension,
  SignalItem,
} from "./industry-intel-snapshot"

// sandbox-scenario (Phase 0 — V2 门户升级专项)
export {
  SandboxScenarioRequestSchema,
  ScenarioResultSchema,
  PredictionPathSchema,
  ActionRecommendationSchema,
  SANDBOX_SCENARIO_REQUEST_VERSION,
  SCENARIO_RESULT_VERSION,
} from "./sandbox-scenario"
export type {
  SandboxScenarioRequest,
  ScenarioResult,
  PredictionPath,
  ActionRecommendation,
} from "./sandbox-scenario"

// intel-sse-events (Phase 0 — V2 门户升级专项)
export {
  IntelSSEEventSchema,
  IntelFlowTickSchema,
  IntelSignalDetectedSchema,
  IntelTopologyUpdatedSchema,
  IntelAlertTacticalSchema,
  IntelEvolutionProposalCreatedSchema,
  IntelAgentHeartbeatSchema,
  GraphNodeSchema,
  GraphEdgeSchema,
  INTEL_SSE_EVENT_VERSION,
} from "./intel-sse-events"
export type {
  IntelSSEEvent,
  IntelFlowTick,
  IntelSignalDetected,
  IntelTopologyUpdated,
  IntelAlertTactical,
  IntelEvolutionProposalCreated,
  IntelAgentHeartbeat,
  GraphNode,
  GraphEdge,
} from "./intel-sse-events"

// dashboard-config (Phase 2 — V2 门户升级专项)
export {
  DashboardConfigSchema,
  PanelConfigSchema,
  PanelDataDependencySchema,
  AgentHeartbeatBindingSchema,
  SSESubscriptionSchema,
  LayoutConfigSchema,
  RouteConfigSchema,
  PerformanceThresholdsSchema,
  DASHBOARD_CONFIG_VERSION,
} from "./dashboard-config"
export type {
  DashboardConfig,
  PanelConfig,
  PanelDataDependency,
  AgentHeartbeatBinding,
  SSESubscription,
  LayoutConfig,
  RouteConfig,
  PerformanceThresholds,
} from "./dashboard-config"

// search (SEARCH-P0-01 联网搜索统一契约层)
export {
  SEARCH_CONTRACT_VERSION,
  SearchEngineTypeSchema,
  // SEARCH-P2-#100：前端一级 mode（颗粒度信号）
  SearchFrontendPrimarySchema,
  SearchRiskLevelSchema,
  SearchFailureReasonSchema,
  // SEARCH-V3-#C1：访问模式与来源类型
  SearchAccessModeSchema,
  SearchSourceKindSchema,
  // SEARCH-V3-#C2：内容质量与引擎尝试
  ContentQualitySchema,
  EngineAttemptSchema,
  // SEARCH-V3-#C5：研究预算
  ResearchBudgetSchema,
  SearchTargetSchema,
  SearchExecutionPlanSchema,
  BrowserSessionProfileSchema,
  SearchTaskEnvelopeSchema,
  SearchActionReceiptSchema,
  SearchEvidencePackSchema,
  SearchExecutionSummarySchema,
  // SEARCH-P2-#101：L3 接管证据 schema
  CaptchaEvidenceSchema,
  // SEARCH-P2-#102：深度研究报告 body schema
  SearchReportBodySchema,
  // SEARCH-P2-#102：研究报告标记正则（const）
  SEARCH_REPORT_MARKER_REGEX,
  // PR-1：ResearchReportV2 契约
  RESEARCH_REPORT_V2_VERSION,
  RESEARCH_REPORT_V2_MARKER_REGEX,
  ResearchReportBodyV2Schema,
  ResearchReportV2MetadataSchema,
  parseResearchReportV2,
  extractTopLevelJson,
} from "./search"
export type {
  SearchEngineType,
  // SEARCH-P2-#100：前端一级 mode 类型
  SearchFrontendPrimary,
  SearchRiskLevel,
  SearchFailureReason,
  // SEARCH-V3-#C1：访问模式与来源类型
  SearchAccessMode,
  SearchSourceKind,
  // SEARCH-V3-#C2：内容质量与引擎尝试
  ContentQuality,
  EngineAttempt,
  // SEARCH-V3-#C5：研究预算
  ResearchBudget,
  SearchTarget,
  SearchExecutionPlan,
  BrowserSessionProfile,
  SearchTaskEnvelope,
  SearchActionReceipt,
  SearchEvidencePack,
  SearchExecutionSummary,
  // SEARCH-P2-#101：L3 接管证据类型
  CaptchaEvidence,
  // SEARCH-P2-#102：深度研究报告 body 类型
  SearchReportBody,
  // PR-1：ResearchReportV2 契约类型
  ResearchReportV2EvidenceRef,
  ResearchReportV2Source,
  ResearchReportV2Finding,
  ResearchReportV2Section,
  ResearchReportV2Comparison,
  ResearchReportV2ChartSeries,
  ResearchReportV2Chart,
  ResearchReportV2Recommendation,
  ResearchReportV2Quality,
  ResearchReportBodyV2,
  ParseResearchReportV2Result,
  ResearchReportV2Metadata,
} from "./search"

// research-projection (SEARCH-V3-#C7 研究上下文投影)
export {
  RESEARCH_PROJECTION_VERSION,
  EvidenceContextItemSchema,
  EngineAttemptProjectionSchema,
  BudgetProjectionSchema,
  ResearchContextProjectionSchema,
} from "./research-projection"
export type {
  EvidenceContextItem,
  EngineAttemptProjection,
  BudgetProjection,
  ResearchContextProjection,
} from "./research-projection"

// conversation-projection (方案 A：Hermes ConversationProjection —— Typed Blocks)
export {
  CONVERSATION_PROJECTION_VERSION,
  AnswerBlockSchema,
  CodeBlockSchema,
  ExecutionSummaryBlockSchema,
  RedactedNoticeBlockSchema,
  SkillActivityBlockSchema,
  AgentActivityBlockSchema,
  EvaluationSummaryBlockSchema,
  ProposalActivityBlockSchema,
  ApprovalActivityBlockSchema,
  RollbackActivityBlockSchema,
  ConversationBlockSchema,
  ProjectionMetaSchema,
  ConversationProjectionSchema,
} from "./conversation-projection"
export type {
  AnswerBlock,
  CodeBlock,
  ExecutionSummaryBlock,
  RedactedNoticeBlock,
  SkillActivityBlock,
  AgentActivityBlock,
  EvaluationSummaryBlock,
  ProposalActivityBlock,
  ApprovalActivityBlock,
  RollbackActivityBlock,
  ConversationBlock,
  ProjectionMeta,
  ConversationProjection,
} from "./conversation-projection"

// M11.2 #10: SkillDraft（Skill 自学习产出契约）
export {
  SkillDraftSchema,
  SkillDraftProposedBySchema,
  SkillDraftStatusSchema,
  SKILL_DRAFT_VERSION,
} from "./skill-draft"
export type {
  SkillDraft,
  SkillDraftProposedBy,
  SkillDraftStatus,
} from "./skill-draft"

// Memory Revision（子任务2 契约化）
export {
  MEMORY_REVISION_VERSION,
  MemoryRevisionEditedBySchema,
  MemoryRevisionCreateInputSchema,
  MemoryRevisionSchema,
  MemoryRevisionRollbackInputSchema,
} from "./memory-revision"
export type {
  MemoryRevision,
  MemoryRevisionCreateInput,
  MemoryRevisionRollbackInput,
  MemoryRevisionEditedBy,
} from "./memory-revision"

// Supermemory（§L.12 批次 C P2.3 契约定义 — 当前 0% 实现）
export {
  SUPERMEMORY_VERSION,
  SupermemoryIngestStatusSchema,
  SupermemoryTierSchema,
  SupermemoryModeSchema,
  SupermemoryIngestInputSchema,
  SupermemoryIngestResultSchema,
  SupermemoryRetrieveInputSchema,
  SupermemoryMemoryEntrySchema,
  SupermemoryRetrieveResultSchema,
  SupermemoryAdapterStatusSchema,
} from "./supermemory"
export type {
  SupermemoryIngestStatus,
  SupermemoryTier,
  SupermemoryMode,
  SupermemoryIngestInput,
  SupermemoryIngestResult,
  SupermemoryRetrieveInput,
  SupermemoryMemoryEntry,
  SupermemoryRetrieveResult,
  SupermemoryAdapterStatus,
} from "./supermemory"

// M11 Phase 2 B1: 记忆域五契约（HERMES_ADAPTER_CONTRACT 1.0.0 → 1.1.0）
export {
  MEMORY_CAPTURE_VERSION,
  MemoryCaptureSourceSchema,
  SensitivitySchema,
  MemoryCaptureInputSchema,
  MemoryCaptureResultSchema,
} from "./memory-capture"
export type {
  MemoryCaptureSource,
  Sensitivity,
  MemoryCaptureInput,
  MemoryCaptureResult,
} from "./memory-capture"

export {
  MEMORY_SEARCH_VERSION,
  MemorySearchInputSchema,
  MemorySearchHitSchema,
  MemorySearchResultSchema,
} from "./memory-search"
export type {
  MemorySearchInput,
  MemorySearchHit,
  MemorySearchResult,
} from "./memory-search"

export {
  MEMORY_DISTILL_VERSION,
  MemoryDistillTriggerSchema,
  MemoryDistillKindSchema,
  MemoryDistillJobSchema,
  MemoryDistillFindingSchema,
  MemoryDistillResultSchema,
} from "./memory-distill"
export type {
  MemoryDistillTrigger,
  MemoryDistillKind,
  MemoryDistillJob,
  MemoryDistillFinding,
  MemoryDistillResult,
} from "./memory-distill"

export {
  SKILL_FORGE_VERSION,
  SkillForgeSignalSchema,
  SkillForgeInputSchema,
  SkillForgeResultSchema,
} from "./skill-forge"
export type {
  SkillForgeSignal,
  SkillForgeInput,
  SkillForgeResult,
} from "./skill-forge"

export {
  CRON_CONTINUITY_VERSION,
  CronContinuityStateSchema,
  CronContinuitySnapshotSchema,
  CronHandoffRecordSchema,
} from "./cron-continuity"
export type {
  CronContinuityState,
  CronContinuitySnapshot,
  CronHandoffRecord,
} from "./cron-continuity"

// Runtime Pool
export {
  RuntimeLeaseRequestSchema,
  RUNTIME_LEASE_REQUEST_VERSION,
  RuntimeLeaseSchema,
  RUNTIME_LEASE_VERSION,
  RuntimeInvokeRequestSchema,
  RUNTIME_INVOKE_REQUEST_VERSION,
  RuntimeInvokeResultSchema,
  RUNTIME_INVOKE_RESULT_VERSION,
  RuntimeHeartbeatEventSchema,
  RUNTIME_HEARTBEAT_EVENT_VERSION,
  RuntimeIncidentSchema,
  RUNTIME_INCIDENT_VERSION,
  LeaseModeSchema,
  RuntimeLeaseStatusSchema,
  SessionActionSchema,
  RuntimeInvokeStatusSchema,
  RuntimeHealthStatusSchema,
  RuntimeIncidentSeveritySchema,
  RuntimeIncidentTypeSchema,
  RuntimeIncidentStatusSchema,
  RUNTIME_POOL_CONTRACT_VERSION,
} from "./runtime-pool"
export type {
  RuntimeLeaseRequest,
  RuntimeLease,
  RuntimeInvokeRequest,
  RuntimeInvokeResult,
  RuntimeHeartbeatEvent,
  RuntimeIncident,
  LeaseMode,
  RuntimeLeaseStatus,
  SessionAction,
  RuntimeInvokeStatus,
  RuntimeHealthStatus,
  RuntimeIncidentSeverity,
  RuntimeIncidentType,
  RuntimeIncidentStatus,
} from "./runtime-pool"

// AuditAction 枚举（CLAUDE.md §8.1 必须留痕的审计动作集合）
// 注：AuditAction 同时是 const value 与 type alias，在 ESM 下命名空间分开、不冲突
export { AuditAction, AUDIT_REQUIRED_ACTIONS } from "./audit-action"

// ─── Answer Composition 契约（HermesClaw V3 第 1 批）─────────────────
// 域：Hermes（Answer Composition / Answer Mode / Evidence / Quality）
export {
  ANSWER_COMPOSITION_VERSION,
  ConversationIntentSchema,
  AnswerModeSchema,
  AnswerStatusSchema,
  EvidenceKindSchema,
  EvidenceVerificationSchema,
  EvidenceRefSchema,
  AnswerSectionSchema,
  AnswerTableSchema,
  AnswerGovernanceSchema,
  AnswerQualitySchema,
  AnswerQualityReportSchema,
  AnswerViewModelSchema,
  AnswerCandidateSchema,
  ExecutionCandidateSchema,
  ExecutionProposalProjectionSchema,
  AnswerExecutionProjectionSchema,
} from "./answer-composition"
export type {
  ConversationIntent,
  AnswerMode,
  AnswerStatus,
  EvidenceKind,
  EvidenceVerification,
  EvidenceRef,
  AnswerSection,
  AnswerTable,
  AnswerGovernance,
  AnswerQuality,
  AnswerQualityReport,
  AnswerViewModel,
  AnswerCandidate,
  AnswerTemplateResolver,
  AnswerTemplate,
  ExecutionCandidate,
  ExecutionProposalProjection,
  AnswerExecutionProjection,
} from "./answer-composition"

// ─── Answer Stream 契约（HermesClaw V3 第 1 批 SSE）─────────────────
export {
  ANSWER_STREAM_VERSION,
  AnswerStreamEventSchema,
} from "./answer-stream"
export type {
  AnswerStreamEvent,
  AnswerStartedEvent,
  AnswerStatusEvent,
  AnswerDeltaEvent,
  AnswerReasoningEvent,
  AnswerCompletedEvent,
  AnswerPartialEvent,
  AnswerFailedEvent,
  AnswerCancelledEvent,
  AnswerTerminalEvent,
} from "./answer-stream"

// PerfEvent / PerfMetric / PerfReport（v3.45 性能基线批次 0 契约新增）
export {
  PERF_EVENT_VERSION,
  PerfSourceSchema,
  PerfCategorySchema,
  PerfEventSchema,
  PerfMetricSchema,
  PerfReportSchema,
} from "./perf-event"
export type {
  PerfSource,
  PerfCategory,
  PerfEvent,
  PerfMetric,
  PerfReport,
} from "./perf-event"

// M4 Channel Metadata discriminated union（投递会话渠道特有元数据）
export {
  CHANNEL_METADATA_SCHEMA_VERSION,
  ChannelMetadataSchemaVersionSchema,
  ChannelMetadataSchema,
  BrowserChannelMetadataSchema,
  TelegramChannelMetadataSchema,
  SlackChannelMetadataSchema,
  FeishuChannelMetadataSchema,
  WecomChannelMetadataSchema,
  DeviceChannelMetadataSchema,
  EmailChannelMetadataSchema,
  WhatsAppChannelMetadataSchema,
  GenericChannelMetadataSchema,
  getMetadataSchemaForChannel,
  validateChannelMetadata,
  validateChannelMetadataWithVersion,
} from "./channel-metadata"
export type { ChannelMetadata } from "./channel-metadata"

// ─── 邀约治理契约（Stage 1 P0 新增）───────────────────────────────
export {
  // schema
  WorkspaceKindSchema,
  InviteCampaignStatusSchema,
  InviteTokenStatusSchema,
  OnboardingOutboxStatusSchema,
  TesterBindingStatusSchema,
  BudgetKindSchema,
  TesterRoleSchema,
  BudgetPolicySchema,
  InviteCampaignSchema,
  InviteTokenSchema,
  TesterWorkspaceBindingSchema,
  InviteOnboardingOutboxSchema,
  CreateBudgetPolicyRequestSchema,
  CreateInviteCampaignRequestSchema,
  RedeemInviteTokenRequestSchema,
  RedeemInviteTokenResponseSchema,
  CreateInviteCampaignResponseSchema,
  // utils
  normalizeEmail,
  emailFingerprintPrefix,
} from "./invite"
export type {
  WorkspaceKind,
  InviteCampaignStatus,
  InviteTokenStatus,
  OnboardingOutboxStatus,
  TesterBindingStatus,
  BudgetKind,
  TesterRole,
  BudgetPolicy,
  InviteCampaign,
  InviteToken,
  TesterWorkspaceBinding,
  InviteOnboardingOutbox,
  CreateBudgetPolicyRequest,
  CreateInviteCampaignRequest,
  RedeemInviteTokenRequest,
  RedeemInviteTokenResponse,
  CreateInviteCampaignResponse,
} from "./invite"

// ─── 治理层常量（Stage 1 P0 新增）───────────────────────────────
export {
  INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD,
  INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE,
  OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS,
  OUTBOX_RETRY_BACKOFF_MS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_CRON_BATCH_LIMIT,
  ONBOARDING_RUN_TERMINAL_TIMEOUT_MS,
} from "./governance-constants"

// ─── 治理层常量（Stage 1 P1 新增）───────────────────────────────
export {
  EMAIL_OUTBOX_CRON_BATCH_LIMIT,
  EMAIL_OUTBOX_RETRY_BACKOFF_MS,
  EMAIL_OUTBOX_MAX_ATTEMPTS,
} from "./governance-constants"

// ─── ScenarioPack 合约（Stage 1 P1 新增）───────────────────────────
export {
  ScenarioEntrypointSchema,
  ScenarioPackVersionSchema,
  ScenarioRiskLevelSchema,
  ScenarioAutomationLevelSchema,
  ScenarioStepDisplaySchema,
  ScenarioTokenPolicySchema,
  ScenarioPackSchema,
  ScenarioPackResolutionSchema,
} from "./scenario-pack"
export type {
  ScenarioEntrypoint,
  ScenarioPackVersion,
  ScenarioRiskLevel,
  ScenarioAutomationLevel,
  ScenarioStepDisplay,
  ScenarioTokenPolicy,
  ScenarioPack,
  ScenarioPackResolution,
} from "./scenario-pack"

// ─── 邀约治理 P1 扩展（Email Outbox + Campaign Detail）────────────
export {
  EmailOutboxStatusSchema,
  InviteEmailOutboxSchema,
  CampaignDetailViewSchema,
  ArchiveInviteCampaignRequestSchema,
  ArchiveInviteCampaignResponseSchema,
  RestoreArchivedCampaignRequestSchema,
  ListInviteCampaignsQuerySchema,
} from "./invite"
export type {
  EmailOutboxStatus,
  InviteEmailOutbox,
  CampaignDetailView,
  ArchiveInviteCampaignRequest,
  ArchiveInviteCampaignResponse,
  RestoreArchivedCampaignRequest,
  ListInviteCampaignsQuery,
} from "./invite"

// ─── ExecutionProposal 契约（HermesClaw V3 第 4 批）─────────────────
// 域：Hermes Runtime Contract（执行提案 / 审批门控 / Dispatch）
export {
  EXECUTION_PROPOSAL_VERSION,
  ExecutionProposalStatusSchema,
  ProposalApprovalStatusSchema,
  ProposalCapabilityTypeSchema,
  CompensationStrategySchema,
  ExecutionProposalStepSchema,
  ExecutionProposalSchema,
  ExecutionProposalCreateRequestSchema,
  ExecutionProposalDispatchRequestSchema,
  ExecutionProposalDispatchResultSchema,
  IngestExecutionEventRequestSchema,
  IngestActionReceiptRequestSchema,
} from "./execution-proposal"
export type {
  ExecutionProposalStatus,
  ProposalApprovalStatus,
  ProposalCapabilityType,
  CompensationStrategy,
  ExecutionProposalStep,
  ExecutionProposal,
  ExecutionProposalCreateRequest,
  ExecutionProposalDispatchRequest,
  ExecutionProposalDispatchResult,
  IngestExecutionEventRequest,
  IngestActionReceiptRequest,
} from "./execution-proposal"

// PR-3：研究报告工作流 runtime 契约（research-workflow.ts）
export {
  ResearchAudienceSchema,
  ResearchPurposeSchema,
  ResearchDepthSchema,
  ResearchLocaleSchema,
  ResearchChartPolicySchema,
  ResearchAutomationLevelSchema,
  ResearchRiskLevelSchema,
  ResearchRequestInputSchema,
  ResearchSectionPlanSchema,
  ResearchChartCandidateSchema,
  ResearchPlanSchema,
  ResearchEvidenceItemSchema,
  ResearchEvidencePackSchema,
  ResearchWorkflowStatusSchema,
  ResearchRunResultSchema,
  RewriteAttemptSchema,
  QualityIssueSchema,
} from "./research-workflow"
export type {
  ResearchAudience,
  ResearchPurpose,
  ResearchDepth,
  ResearchLocale,
  ResearchChartPolicy,
  ResearchAutomationLevelInput,
  ResearchRiskLevelInput,
  ResearchRequestInput,
  ResearchSectionPlan,
  ResearchChartCandidate,
  ResearchPlan,
  ResearchEvidenceItem,
  ResearchEvidencePack,
  ResearchWorkflowStatus,
  ResearchRunResult,
  RewriteAttempt,
  QualityIssue,
} from "./research-workflow"

// PR-4：ResearchReportProfile 契约（Industry Pack schema / capability contract）
export {
  ResearchSectionTemplateSchema,
  ResearchChartTypeSchema,
  ResearchChartRuleSchema,
  ResearchQualityRuleSeveritySchema,
  ResearchQualityRuleSchema,
  ResearchComparisonDimensionSchema,
  ResearchReportProfileSchema,
  GENERIC_RESEARCH_PROFILE,
  ProfileResolutionReasonSchema,
  ResearchProfileResolutionSchema,
  CanaryThresholdsConfigSchema,
  DEFAULT_CANARY_THRESHOLDS_CONFIG,
  ProfileProposalTypeSchema,
  ResearchProfileProposalSchema,
  SnapshotStatusSchema,
  ResearchProfileSnapshotSchema,
} from "./research-report-profile"
export type {
  ResearchSectionTemplate,
  ResearchChartType,
  ResearchChartRule,
  ResearchQualityRuleSeverity,
  ResearchQualityRule,
  ResearchComparisonDimension,
  ResearchReportProfile,
  ProfileResolutionReason,
  ResearchProfileResolution,
  CanaryThresholdsConfig,
  ProfileProposalType,
  ResearchProfileProposal,
  SnapshotStatus,
  ResearchProfileSnapshot,
} from "./research-report-profile"

// ============================================================
// PR-4A: Artifact 运行时契约与对话投影 block
// ============================================================
export {
  ArtifactPreviewKindSchema,
  ArtifactSensitivitySchema,
  ArtifactStatusSchema,
  ArtifactReceiptStatusSchema,
  ArtifactApprovalStatusSchema,
  ArtifactMetadataSchema,
  ARTIFACT_CREATED_EVENT_VERSION,
  ArtifactCreatedEventSchema,
  ARTIFACT_FAILED_EVENT_VERSION,
  ArtifactFailedEventSchema,
  ArtifactBlockSchema,
  toSha256Prefix,
  canArtifactBeReady,
} from "./artifact"
export type {
  ArtifactPreviewKind,
  ArtifactSensitivity,
  ArtifactStatus,
  ArtifactReceiptStatus,
  ArtifactApprovalStatus,
  ArtifactMetadata,
  ArtifactCreatedEvent,
  ArtifactFailedEvent,
  ArtifactBlock,
} from "./artifact"

// ============================================================
// P0 上下文安全边界（第二批架构修复 — Context Security Boundary）
// 域：Hermes Control Kernel（策略与治理层）
// 依据：docs/security/p0-context-leak-incident-2026-07-17.md 第二批计划
// ============================================================
export {
  CONTEXT_SECURITY_VERSION,
  // 数据分级
  DataClassificationSchema,
  ClassificationCeilingSchema,
  // ContextRequest
  ContextPurposeSchema,
  RequestedCapabilitySchema,
  DataSelectorSchema,
  ContextActorSchema,
  ContextRequestSchema,
  // ContextCapsule
  CapsuleContentItemSchema,
  DenialReasonCodeSchema,
  CapsuleDeniedItemSchema,
  ContextCapsuleSchema,
  // OutputDecision
  OutputDecisionStatusSchema,
  OutputRiskLevelSchema,
  OutputDecisionSchema,
  // 强制拒绝常量
  FORBIDDEN_REQUEST_FIELDS,
  RESTRICTED_RESOURCE_CLASSES,
  DENIAL_REASON_MESSAGES,
} from "./context-security"
export type {
  DataClassification,
  ClassificationCeiling,
  ContextPurpose,
  RequestedCapability,
  DataSelector,
  ContextActor,
  ContextRequest,
  CapsuleContentItem,
  DenialReasonCode,
  CapsuleDeniedItem,
  ContextCapsule,
  OutputDecisionStatus,
  OutputRiskLevel,
  OutputDecision,
} from "./context-security"

// 契约版本集中注册表（MVP 发布前修复）
export {
  CONTRACT_VERSIONS,
  listContractVersions,
  validateContractVersion,
  validateAllContractVersions,
} from "./contract-versions"

// ORRIX Capability Contract v1（N0 契约冻结）
export {
  CAPABILITY_LIFECYCLE,
  CAPABILITY_OWNER_TYPE,
  SIDE_EFFECT,
  CONFLICT_RESOLUTION_MODE,
  CAPABILITY_EXCLUSION_CODE,
  CapabilityContractError,
  validateCapabilityContract,
  validateCapabilityImplementation,
  validatePolicyBinding,
  assertImplementationWithinContract,
  assertLifecycleTransition,
  satisfiesContractRange,
  toCapabilityContractV1,
} from "./capability-contract"
export type {
  DataClass,
  CapabilityLifecycle,
  CapabilityOwnerType,
  SideEffect,
  ConflictResolutionMode,
  CapabilityExclusionCode,
  CapabilityContractV1,
  CapabilityImplementationV1,
  CapabilityPolicyBindingV1,
  CapabilityRuntimeStatusV1,
  CapabilityCandidate,
  CapabilityCandidateSet,
  ValidationError,
  ValidationResult,
  CapabilityContractAdapterResult,
} from "./capability-contract"

export {
  HARNESS_PLAN_VERSION,
  HARNESS_NODE_TYPE,
  CONVERGENCE_TYPE,
  HARNESS_AUTHZ_ISSUANCE_MODE,
  HARNESS_NODE_STATUS,
  CONVERGENCE_OUTCOME,
  CONVERGENCE_DISPOSITION,
  HARNESS_AUDIT_EVENT,
  HarnessNodeSchema,
  HarnessPlanSchema,
  HarnessAuthorizationSchema,
  HarnessNodeResultSchema,
  HarnessConvergenceResultSchema,
  computePlanHash,
} from "./harness-plan"
export type {
  HarnessNodeType,
  ConvergenceType,
  HarnessNode,
  VersionFreezeBlock,
  HarnessPlanV1,
  HarnessAuthzIssuanceMode,
  HarnessAuthorizationV1,
  HarnessNodeStatus,
  HarnessNodeResultV1,
  ConvergenceOutcome,
  ConvergenceDisposition,
  HarnessConvergenceResultV1,
  HarnessAuditEvent,
} from "./harness-plan"

// ============================================================
// KB-0: Knowledge Evidence Plane 契约（ORRIX 企业知识库 Phase 0）
// 域：Industry Pack Layer（Enterprise Knowledge Pack）+ Governance 投影
// ============================================================
export {
  KNOWLEDGE_CONTRACT_VERSION,
  KnowledgeAssetKindSchema,
  KnowledgeSensitivitySchema,
  KnowledgeAssetStatusSchema,
  KnowledgeAssetIngestRequestSchema,
  KnowledgeQueryEnvelopeSchema,
  KnowledgeEvidenceLocatorSchema,
  KnowledgeEvidenceItemSchema,
  KnowledgeAnswerStatusSchema,
  KnowledgeAnswerWithEvidenceSchema,
  KnowledgeEvidenceReceiptSchema,
  KnowledgeIndexSnapshotSchema,
  KnowledgeEvaluationReportSchema,
  KnowledgeDocTypeSchema,
  KnowledgeContractMetaSchema,
  KnowledgeMeetingMinutesMetaSchema,
  KnowledgeWorkingPaperMetaSchema,
  KNOWLEDGE_DOC_META_SCHEMAS,
} from "./knowledge"
export type {
  KnowledgeAssetKind,
  KnowledgeSensitivity,
  KnowledgeAssetStatus,
  KnowledgeAssetIngestRequest,
  KnowledgeQueryEnvelope,
  KnowledgeEvidenceLocator,
  KnowledgeEvidenceItem,
  KnowledgeAnswerStatus,
  KnowledgeAnswerWithEvidence,
  KnowledgeEvidenceReceipt,
  KnowledgeIndexSnapshot,
  KnowledgeEvaluationReport,
  KnowledgeDocType,
} from "./knowledge"


// ============================================================
// Deep Research Studio 契约（Gemini Deep Research 形态 · 2026-08-29）
// 域：Hermes Control Kernel（编排 + Plan + 报告）
// 端到端 4 阶段：Clarify → Plan → Stream (SSE) → Preview
// ============================================================
export {
  RESEARCH_STUDIO_VERSION,
  CLARIFY_RESPONSE_VERSION,
  PLAN_RESPONSE_VERSION,
  RENDER_HTML_VERSION,
  RESEARCH_STREAM_EVENT_VERSION,
  // Stage 1 Clarify
  ClarifyOptionSchema,
  ClarifyQuestionSchema,
  ClarifyRequestSchema,
  ClarifyResponseSchema,
  ClarifyAnswerSchema,
  // Stage 2 Plan
  PlanRequestSchema,
  PlanOutlineItemSchema,
  PlanSourceSchema,
  PlanResponseSchema,
  // Stage 3 Stream SSE
  PlanReadyEventSchema,
  SourceFoundEventSchema,
  SubQueryDoneEventSchema,
  AggregatorDoneEventSchema,
  DoneEventSchema,
  ErrorEventSchema,
  ResearchStreamEventSchema,
  // Stage 4 Preview
  KpiMetricSchema,
  HtmlBarItemSchema,
  HtmlTableSchema,
  HtmlTimelineItemSchema,
  HtmlHeatmapSchema,
  HtmlRadarSchema,
  HtmlChartTypeSchema,
  HtmlSectionSchema,
  RenderHtmlRequestSchema,
  RenderHtmlResponseSchema,
  RenderHtmlCacheKeySchema,
  RenderHtmlStartResponseSchema,
  RenderHtmlPollResponseSchema,
  // HTML 安全校验（CLAUDE.md §14 红线）
  detectUnsafeHtml,
} from "./research-studio"
export type {
  ClarifyOption,
  ClarifyQuestion,
  ClarifyRequest,
  ClarifyResponse,
  ClarifyAnswer,
  PlanRequest,
  PlanOutlineItem,
  PlanSource,
  PlanResponse,
  PlanReadyEvent,
  SourceFoundEvent,
  SubQueryDoneEvent,
  AggregatorDoneEvent,
  DoneEvent,
  ErrorEvent,
  ResearchStreamEvent,
  KpiMetric,
  HtmlBarItem,
  HtmlTable,
  HtmlTimelineItem,
  HtmlHeatmap,
  HtmlRadar,
  HtmlChartType,
  HtmlSection,
  RenderHtmlRequest,
  RenderHtmlResponse,
  RenderHtmlCacheKey,
  RenderHtmlStartResponse,
  RenderHtmlPollResponse,
} from "./research-studio"



// ── SurveySubmission（4+X 数字员工诊断问卷，Contract-First）─────────────
export {
  SURVEY_SUBMISSION_VERSION,
  SurveyModeSchema,
  SurveyBusinessTypeSchema,
  SurveyCoreGoalSchema,
  SurveyClientProfileSchema,
  SurveyGuardrailsSchema,
  SurveyAnswerValueSchema,
  SurveyModuleAnswersSchema,
  SurveyModuleGroupKeySchema,
  SurveyFiveGetsChecklistSchema,
  createEmptyFiveGetsChecklist,
  SurveySubmissionSchema,
  SURVEY_MODULE_GROUP_KEYS,
  flattenSurveyAnswers,
} from "./survey-submission"
export type {
  SurveyMode,
  SurveyBusinessType,
  SurveyCoreGoal,
  SurveyClientProfile,
  SurveyGuardrails,
  SurveyAnswerValue,
  SurveyModuleAnswers,
  SurveyModuleGroupKey,
  SurveyFiveGetsChecklist,
  SurveySubmission,
} from "./survey-submission"

// ── Compass V2（全球企业 AI 诊断罗盘：四国基线 / 香港 Top 20 行业 / 三大套餐）──
export {
  COMPASS_SUBMISSION_VERSION,
  CompassCountrySchema,
  CompassCurrencyCodeSchema,
  ComplianceLawSchema,
  CountryBaselineSchema,
  IndustryProfileSchema,
  CompassPackageModeSchema,
  PackageDefinitionSchema,
  KbAssetTypeSchema,
  KbCleaningOperatorSchema,
  KbChunkingModeSchema,
  KbEmbeddingModelSchema,
  KbVectorStoreSchema,
  KnowledgePipelineSchema,
  CompassClientProfileSchema,
  CompassFiveGetsChecklistSchema,
  CompassSubmissionSchema,
  COMPASS_MODULE_GROUP_KEYS,
  flattenCompassAnswers,
} from "./compass-v2-schema"
export type {
  CompassCountry,
  CompassCurrencyCode,
  ComplianceLaw,
  CountryBaseline,
  IndustryProfile,
  CompassPackageMode,
  PackageDefinition,
  KbAssetType,
  KbCleaningOperator,
  KbChunkingMode,
  KbEmbeddingModel,
  KbVectorStore,
  KnowledgePipeline,
  CompassClientProfile,
  CompassFiveGetsChecklist,
  CompassSubmission,
  CompassModuleGroupKey,
} from "./compass-v2-schema"
export {
  SurveySupplementsSchema,
} from "./compass-v2-schema"
export type {
  SurveySupplements,
} from "./compass-v2-schema"
