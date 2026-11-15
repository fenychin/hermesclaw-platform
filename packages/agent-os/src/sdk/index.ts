/**
 * Industry Pack SDK — 公开出口
 *
 * 在 v0.x 阶段以 src/lib/industry-pack-sdk 形式存在，未来（v0.13+）演进为
 * packages/industry-pack-sdk 时，外部 import 路径 `./`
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
  validateRuntimeModules,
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

// 注：Growth Pack 行业实体 schema / 获客纯逻辑 / 内容工厂纯逻辑
// 已迁移至行业包 src/ 目录（Phase 5 底座剥离，见 docs/phase-1-5-coupling-fix-plan.md §1.5.3），
// 消费方通过行业包别名路径（growth-schemas / growth-logic / growth-content）导入。

export { mapLegacyManifest } from "./legacy-mapper"

// 注：行业包工作流输出提取器已迁移至各行业包 src/ 目录
// （Phase 5 底座剥离，见 docs/phase-1-5-coupling-fix-plan.md §1.5.3）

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

// ─── Phase 2：PackRuntimeEffect 挂载器 —— 双轨执行的 Runtime 轨 ────
// 设计文档：docs/pack-runtime-context-design.md §4.2/§5/§6
// 行业无关：挂载流程对任意 packId 通用，零行业硬编码（RT-501 扫描范围）
export {
  PACK_RUNTIME_MOUNT_VERSION,
  PROMPT_SUSPICIOUS_PATTERNS,
  mountPackEffects,
  unmountPackEffects,
  getDisposerStoreSize,
  clearDisposerStore,
  PackEffectPathError,
  PackEffectInjectionError,
  PackEffectMountError,
} from "./pack-runtime-mounter"
export type {
  MountDeps,
  UnmountDeps,
  MountResult,
  PackRuntimeAuditAction,
  PackRuntimeAuditEntry,
} from "./pack-runtime-mounter"

// ─── B5：Pack 清单 Ed25519 detached signature（manifest.sig.json） ───
export {
  PACK_SIGNATURE_FILE,
  PACK_SIGNATURE_ALGORITHM,
  computeManifestHash,
  signManifestFile,
  verifyManifestFileSignature,
} from "./pack-signing"
export type { PackManifestSignature, VerifyManifestSignatureInput } from "./pack-signing"
