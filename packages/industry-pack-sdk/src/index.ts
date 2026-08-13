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

export { mapLegacyManifest } from "./legacy-mapper"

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
