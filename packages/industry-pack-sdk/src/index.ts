/**
 * Industry Pack SDK — 公开出口
 *
 * 在 v0.x 阶段以 src/lib/industry-pack-sdk 形式存在，未来（v0.13+）演进为
 * packages/industry-pack-sdk 时，外部 import 路径 `@hermesclaw/industry-pack-sdk`
 * 保持不变（见 tsconfig path 别名）。
 *
 * SDK 边界（CLAUDE.md §3.2）：
 * - 只放装载 + 校验 + Schema，不写任何具体行业的业务实现
 * - 不直接 import src/lib/server/* 内部实现，只通过 @/contracts 与文件系统对接
 * - 装载阶段经 zod 强校验，不通过即拒绝
 */

export {
  loadIndustryManifest,
  getCachedManifest,
  listIndustryWorkflows,
  loadIndustryWorkflows,
  loadIndustryWorkflowDag,
  loadIndustryWorkflowSteps,
  loadIndustryWorkflow,
  loadIndustryAgents,
  loadIndustryPrompt,
  loadIndustryDashboards,
  loadIndustryConnectors,
  loadIndustrySkills,
  loadIndustrySchemas,
  loadIndustryEvalRules,
  loadIndustryDashboardConfig,
  loadIndustryResearchProfiles,
  clearResearchProfileCache,
  validateIndustryPackCompatibility,
  clearCache,
  clearManifestCache,
  configureIndustryPackLoader,
  setCachedManifest,
} from "./loader"

export {
  registerCriticalActionTypes,
  unregisterCriticalActionTypes,
  getCriticalActionTypes,
  getAllCriticalActionTypes,
  isCriticalActionTypeRegistered,
  clearCriticalActionTypes,
} from "./critical-action-registry"

export {
  WorkflowMetaSchema,
  WorkflowDagFileSchema,
  WorkflowStepsFileSchema,
  PackAgentAssetSchema,
  PackWorkflowAssetSchema,
  PackSkillAssetSchema,
} from "./schemas"

export type {
  WorkflowMeta,
  WorkflowDagFile,
  WorkflowStepsFile,
  PackAgentAsset,
  PackWorkflowAsset,
  PackSkillAsset,
} from "./schemas"

// CC-1：Growth Pack 行业实体 Zod 校验 schema（18 个，Industry Pack 层）
export {
  IcpProfileSchema,
  ComplianceProfileSchema,
  SequenceTemplateSchema,
  ProspectSchema,
  ProspectAssessmentSchema,
  OutreachDraftSchema,
  PersonaProfileSchema,
  VoiceProfileSchema,
  BrandKitSchema,
  RenderProfileSchema,
  ReferenceAnalysisSchema,
  VideoScriptSchema,
  ShotCandidateSchema,
  ShotSelectionSchema,
  VoiceTrackSchema,
  MasterVideoSchema,
  CoverImageSchema,
  PerformanceSnapshotSchema,
  GrowthIndustrySchemas,
  GROWTH_SCHEMA_COUNT,
  OutboundCampaignInputSchema,
  ContentFactoryInputSchema,
} from "./growth-schemas"
export type {
  IcpProfile,
  ComplianceProfile,
  SequenceTemplate,
  Prospect,
  ProspectAssessment,
  OutreachDraft,
  PersonaProfile,
  VoiceProfile,
  BrandKit,
  RenderProfile,
  ReferenceAnalysis,
  VideoScript,
  ShotCandidate,
  ShotSelection,
  VoiceTrack,
  MasterVideo,
  CoverImage,
  PerformanceSnapshot,
  OutboundCampaignInput,
  ContentFactoryInput,
} from "./growth-schemas"

export { mapLegacyManifest } from "./legacy-mapper"

// CC-3：获客纯逻辑（去重 / 字段最小化 / 可解释评分 / 导入校验）
export {
  MAX_PROSPECT_IMPORT,
  APPROVED_PROSPECT_SOURCES,
  ProspectRawSchema,
  ProspectImportInputSchema,
  validateProspectImport,
  normalizeProspectKey,
  dedupeProspects,
  minimizeProspectFields,
  MINIMIZED_PROSPECT_FIELDS,
  scoreAgainstIcp,
  checkSuppression,
  generateOutreachDraft,
  computeDraftDiff,
} from "./growth-logic"
export type {
  ApprovedProspectSource,
  ProspectRaw,
  ProspectImportInput,
  ImportValidationResult,
  IcpScoringContext,
  ExplainableScore,
  OutreachDraftInput,
  OutreachDraftResult,
} from "./growth-logic"

// CC-6：内容工厂纯逻辑（IP 脚本 + 分镜 + 禁用主张检查）
export {
  PROHIBITED_CLAIMS,
  checkProhibitedClaims,
  generateIpScript,
  validateReferenceLicense,
  computeOriginalityCheck,
  buildReferenceAnalysis,
  checkVoiceConsent,
  checkVoiceQuality,
  checkBudget,
  resolveShotFailure,
  computeMasterDuration,
  buildFfmpegParams,
  checkDistributionMode,
  DISTRIBUTION_PLATFORMS,
  summarizePerformance,
  evaluateAgainstBaseline,
  suggestNextTopic,
  detectDegradation,
  HOT_REFERENCE_PLATFORMS,
  HOT_REFERENCE_REGIONS,
  parseCount,
  parseVideoIdFromUrl,
  computeTrendScore,
  normalizeHotReference,
} from "./growth-content"
export type {
  ProhibitedClaimCheck,
  IpScriptInput,
  IpScriptResult,
  ShotDefinition,
  ReferenceIngestInput,
  DeconstructResult,
  VoiceConsentCheck,
  QualityCheck,
  BudgetCheck,
  ShotFailureDecision,
  FfmpegComposeInput,
  DistributionPlatform,
  DistributionMode,
  DistributionModeCheck,
  PerformanceMetric,
  PerformanceSummary,
  EvaluationVerdict,
  AttributionDimension,
  DegradationSignal,
  HotReferencePlatform,
  HotReferenceRaw,
  NormalizedHotReference,
  HotReferenceNormalizeResult,
} from "./growth-content"

export {
  extractWorkflowDevLetter,
  extractWorkflowGradeInfo,
} from "./output-extractors"

export type {
  WorkflowDevLetterDraft,
  WorkflowGradeInfo,
} from "./output-extractors"

export { IndustryPackManifestSchema } from './types'
export type {
  IndustryPackManifest,
  IndustryPackLoaderOptions,
  IndustryPackAuditEvent,
  CompatibilityCheckResult,
} from './types'
export { IndustryPackLoader } from './loader'

export { validateSkillMd, parseFrontmatter } from "./skill-validator"
export type { SkillMdValidationResult } from "./skill-validator"

// P1-7 修复（AGENTS.md §2.3）：Manifest 编译器从 Hermes 域迁移至 SDK 层
export { compilePackManifest } from "./manifest-compiler"

// Stage 1 P1：ScenarioPack 加载器
export {
  resolveScenarioPack,
  resolveScenarioPacks,
  parseScenarioRef,
  resolveScenarioRef,
  clearScenarioCache,
} from "./scenario-pack-loader"
