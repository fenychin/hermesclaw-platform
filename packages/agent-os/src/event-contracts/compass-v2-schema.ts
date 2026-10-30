import { z } from "zod"
import {
  SurveyAnswerValueSchema,
  SurveyClientProfileSchema,
  SurveyCoreGoalSchema,
  SurveyFiveGetsChecklistSchema,
  SurveyGuardrailsSchema,
  SurveyModeSchema,
  SurveyModuleAnswersSchema,
} from "./survey-submission"

/**
 * Compass V2 —— 全球企业 AI 诊断罗盘专家（Global Diagnostic Compass V2.0）契约
 *
 * Contract-First：四国基线 / 香港 Top 20 行业 / 三大套餐（4+X / 6+X / 知识库基建）
 * 的完整类型契约。常量数据（基线矩阵、行业字典、套餐配置）存放于应用层
 * `apps/web/src/lib/compass/country-industry-const.ts`，并以本文件导出的
 * zod schema 作为类型来源（`satisfies` 校验），严禁前端组件硬编码无类型 JSON。
 *
 * 机密边界：本契约仅承载问卷业务字段；任何系统内部文档名/表名/路由不得进入。
 */

/** 本契约独立版本（随字段演进递增）。 */
export const COMPASS_SUBMISSION_VERSION = "2.0"

// ── 国家/地区边界 ────────────────────────────────────────────────

/** 首期覆盖的四国/地区 */
export const CompassCountrySchema = z.enum(["hk", "cn", "us", "uk"])
export type CompassCountry = z.infer<typeof CompassCountrySchema>

/** 货币代码（随国家切换） */
export const CompassCurrencyCodeSchema = z.enum(["HKD", "CNY", "USD", "GBP"])
export type CompassCurrencyCode = z.infer<typeof CompassCurrencyCodeSchema>

/** 属地合规铁律条目 */
export const ComplianceLawSchema = z.object({
  /** 法规缩写（如 PDPO / PIPL / HIPAA / UK GDPR） */
  code: z.string().max(40),
  /** 面向客户的法规全称 */
  label: z.string().max(120),
  /** 治理 scope（如 私隐脱敏 / 广告极限词 / 医疗隐私 / 金融合规） */
  scope: z.string().max(80),
})
export type ComplianceLaw = z.infer<typeof ComplianceLawSchema>

/**
 * 国家/地区商业与治理边界基线（Country Boundary Matrix 单条）。
 * 应用层常量以此 schema 为类型来源；服务端方案引擎据此切换货币、用工成本、
 * 获客生态与合规红线。
 */
export const CountryBaselineSchema = z.object({
  country: CompassCountrySchema,
  /** 国旗 emoji */
  flag: z.string().max(8),
  /** 展示名（如 中国香港） */
  label: z.string().max(40),
  currencyCode: CompassCurrencyCodeSchema,
  /** 货币符号（HK$ / ¥ / $ / £） */
  currencySymbol: z.string().max(4),
  /** 前线基准月薪（本地货币数值） */
  baselineFrontlineSalary: z.number().positive(),
  /** 月薪滑块范围 */
  salarySliderMin: z.number().positive(),
  salarySliderMax: z.number().positive(),
  salarySliderStep: z.number().positive(),
  /** 宏观业态占比（服务业/制造业等） */
  sectorShares: z
    .array(z.object({ sector: z.string().max(40), sharePct: z.number().min(0).max(100) }))
    .min(1),
  /** 核心私域/营销生态 */
  privateDomainChannels: z.array(z.string().max(40)).min(1),
  /** 支付与锁客生态 */
  paymentMethods: z.array(z.string().max(40)).min(1),
  /** 属地合规铁律 */
  complianceLaws: z.array(ComplianceLawSchema).min(1),
  /** 算账基数（本地货币/月）：外包试错基础节省 / 单店防爽约挽回 / 单店财务跑冒滴漏 */
  savingsBase: z.object({
    outsourcingMonthly: z.number().positive(),
    noShowPerBranchMonthly: z.number().positive(),
    financeLeakPerBranchMonthly: z.number().positive(),
  }),
})
export type CountryBaseline = z.infer<typeof CountryBaselineSchema>

// ── 行业业态字典 ────────────────────────────────────────────────

/** 细分行业业态（含占比权重与核心痛点锚点） */
export const IndustryProfileSchema = z.object({
  /** 稳定行业 ID（写入提交载荷 industryId） */
  id: z.string().max(80),
  /** 行业名 */
  name: z.string().max(80),
  /** 业态占比权重（%） */
  sharePct: z.number().min(0).max(100),
  /** 核心痛点锚点（切换行业时展示并预填） */
  painPoints: z.array(z.string().max(60)).min(1),
  /** 切换行业时自动预填的默认痛点答案（questionId → 答案值，可选） */
  prefillAnswers: z.record(z.string().min(1), SurveyAnswerValueSchema).optional(),
})
export type IndustryProfile = z.infer<typeof IndustryProfileSchema>

// ── 三大套餐 ────────────────────────────────────────────────

export const CompassPackageModeSchema = z.enum([
  /** 套餐 1：4+X 业务增长包 */
  "growth_4x",
  /** 套餐 2：6+X 全域企管包 */
  "enterprise_6x",
  /** 套餐 3：企业 AI 知识库与知识图谱基建包 */
  "knowledge_infra",
])
export type CompassPackageMode = z.infer<typeof CompassPackageModeSchema>

export const PackageDefinitionSchema = z.object({
  id: CompassPackageModeSchema,
  /** 套餐名（如 4+X 业务增长标准包） */
  name: z.string().max(60),
  tagline: z.string().max(120),
  description: z.string().max(200),
  /** 模块清单（如 营销/销售/客服/运营/X） */
  modules: z.array(z.string().max(20)).min(1),
})
export type PackageDefinition = z.infer<typeof PackageDefinitionSchema>

// ── 套餐 3：知识库 ETL 管线配置 ────────────────────────────────

/** 阶段 1：多模态数据源类型 */
export const KbAssetTypeSchema = z.enum([
  /** 复杂排版文档（PDF/Word/Markdown/TXT） */
  "complex_docs",
  /** 影像与扫描件（病历/底稿/手写单/证照发票） */
  "scans",
  /** 音视频多模态资产（录音/监控/培训视频/语音备忘） */
  "av_media",
])
export type KbAssetType = z.infer<typeof KbAssetTypeSchema>

/** 阶段 2：深度清洗算子 */
export const KbCleaningOperatorSchema = z.enum([
  /** 复杂跨页表格无损还原 */
  "table_restore",
  /** 科学公式与专业符号保留（LaTeX） */
  "formula_preserve",
  /** 多语种高精度 OCR 与 ASR 转写 */
  "multilingual_ocr_asr",
  /** 隐私与合规前置清洗（PDPO/PIPL/HIPAA 实体脱敏） */
  "privacy_masking",
])
export type KbCleaningOperator = z.infer<typeof KbCleaningOperatorSchema>

/** 阶段 3：分片模式 */
export const KbChunkingModeSchema = z.enum([
  /** 语义边界自适应分片 */
  "semantic",
  /** 父子文档层级分片 */
  "parent_child",
])
export type KbChunkingMode = z.infer<typeof KbChunkingModeSchema>

/** 阶段 4：Embedding 模型（决定向量维度与内存占用） */
export const KbEmbeddingModelSchema = z.enum([
  /** BGE-M3 多语言稠密向量（1024 维，本地化友好） */
  "bge_m3",
  /** OpenAI text-embedding-3-large（3072 维，精度上限更高） */
  "openai_3_large",
])
export type KbEmbeddingModel = z.infer<typeof KbEmbeddingModelSchema>

/** 阶段 5：向量库落库底座 */
export const KbVectorStoreSchema = z.enum([
  /** PGVector（复用关系库，零额外运维） */
  "pgvector",
  /** Qdrant / Milvus 独立集群 */
  "qdrant_milvus",
  /** 混合检索重排护栏（Reranker + 阈值拒答转人工） */
  "hybrid_rerank_guardrail",
])
export type KbVectorStore = z.infer<typeof KbVectorStoreSchema>

/** 知识库 ETL 管线配置（5 阶段） */
export const KnowledgePipelineSchema = z.object({
  /** 阶段 1：数据源类型（多选） */
  assetTypes: z.array(KbAssetTypeSchema).min(1),
  /** 阶段 1：预估存量文档总页数 */
  totalDocPages: z.number().int().min(1000).max(500_000),
  /** 阶段 1：音视频总时长（小时） */
  totalAvHours: z.number().min(10).max(5000),
  /** 阶段 2：清洗算子（多选） */
  cleaningOperators: z.array(KbCleaningOperatorSchema).min(1),
  /** 阶段 3：分片模式 */
  chunkingMode: KbChunkingModeSchema,
  /** 阶段 3：Chunk Size（Token） */
  chunkSizeTokens: z.union([z.literal(256), z.literal(512), z.literal(1024)]),
  /** 阶段 3：Chunk 重叠率（%） */
  chunkOverlapPct: z.number().int().min(10).max(25),
  /** 阶段 4：稠密+稀疏混合检索 */
  hybridRetrieval: z.boolean(),
  /** 阶段 4：行业知识图谱三元组抽取 */
  graphExtraction: z.boolean(),
  /** 阶段 4：Embedding 模型（决定向量维度与内存占用） */
  embeddingModel: KbEmbeddingModelSchema.default("bge_m3"),
  /** 阶段 5：向量库底座 */
  vectorStore: KbVectorStoreSchema,
})
export type KnowledgePipeline = z.infer<typeof KnowledgePipelineSchema>

// ── 提交载荷 ────────────────────────────────────────────────

/** 罗盘 V2 企业基线（跨国通用了薪资字段与行业 ID） */
export const CompassClientProfileSchema = z.object({
  clientName: z.string().max(120),
  /** 细分行业 ID（来自行业字典；空串 = 未选择） */
  industryId: z.string().max(80),
  branchCount: z.number().int().min(1).max(50),
  frontlineStaffCount: z.number().int().min(1).max(200),
  /** 前线员工平均月薪（按所选国家本地货币数值） */
  avgMonthlySalary: z.number().min(500).max(200_000),
  /** No-Show / 超时流失率预估（%） */
  noShowRatePct: z.number().min(1).max(80),
  coreGoal: SurveyCoreGoalSchema.nullable(),
})
export type CompassClientProfile = z.infer<typeof CompassClientProfileSchema>

/**
 * 现场补充说明（questionId → 客户原话/现场数据/特殊约束，≤500 字/题）。
 * 与答案组并行存放：既有单选/多选结构不变，补充文本用于提升方案真实性与可落地性
 * （方案必须显式引用，如「客户补充：…」）。
 */
export const SurveySupplementsSchema = z.record(z.string().min(1), z.string().max(500))
export type SurveySupplements = z.infer<typeof SurveySupplementsSchema>

/** 五拿签核单（V2 扩展：套餐 3 首批样本移交确认） */
export const CompassFiveGetsChecklistSchema = SurveyFiveGetsChecklistSchema.extend({
  /** 首批 50 份高价值非结构化文档（含复杂表格/扫描件）测试集移交承诺 */
  knowledgeSampleHandoverConfirmed: z.boolean(),
})
export type CompassFiveGetsChecklist = z.infer<typeof CompassFiveGetsChecklistSchema>

/**
 * 罗盘 V2 提交载荷（前后端共享 wire format）。
 * hrAgent / financeAgent 仅在套餐 2（6+X）启用；knowledgePipeline 仅在套餐 3 填写
 * （但允许随载荷一并提交作为增值底座）。
 */
export const CompassSubmissionSchema = z.object({
  contractVersion: z.literal(COMPASS_SUBMISSION_VERSION),
  mode: SurveyModeSchema,
  country: CompassCountrySchema,
  packageMode: CompassPackageModeSchema,
  clientProfile: CompassClientProfileSchema,
  guardrails: SurveyGuardrailsSchema,
  marketingAgent: SurveyModuleAnswersSchema,
  salesAgent: SurveyModuleAnswersSchema,
  csAgent: SurveyModuleAnswersSchema,
  opsAgent: SurveyModuleAnswersSchema,
  hrAgent: SurveyModuleAnswersSchema,
  financeAgent: SurveyModuleAnswersSchema,
  xGovernance: SurveyModuleAnswersSchema,
  knowledgePipeline: KnowledgePipelineSchema.optional(),
  /** 现场补充说明（每题可附客户原话/现场数据，提升方案真实性与可落地性） */
  supplements: SurveySupplementsSchema.default({}),
  fiveGetsChecklist: CompassFiveGetsChecklistSchema,
})
export type CompassSubmission = z.infer<typeof CompassSubmissionSchema>

/** 全部模块答案组键（含 V2 扩展的 HR / 财务），稳定顺序 */
export const COMPASS_MODULE_GROUP_KEYS = [
  "marketingAgent",
  "salesAgent",
  "csAgent",
  "opsAgent",
  "hrAgent",
  "financeAgent",
  "xGovernance",
] as const
export type CompassModuleGroupKey = (typeof COMPASS_MODULE_GROUP_KEYS)[number]

/** 合并全部七个模块答案组为扁平 questionId → 答案 映射（只读推导用） */
export function flattenCompassAnswers(
  submission: Pick<
    CompassSubmission,
    | "marketingAgent"
    | "salesAgent"
    | "csAgent"
    | "opsAgent"
    | "hrAgent"
    | "financeAgent"
    | "xGovernance"
  >,
): Record<string, z.infer<typeof SurveyAnswerValueSchema>> {
  const flat: Record<string, z.infer<typeof SurveyAnswerValueSchema>> = {}
  for (const key of COMPASS_MODULE_GROUP_KEYS) {
    const group = submission[key]
    for (const [qid, value] of Object.entries(group ?? {})) {
      flat[qid] = value
    }
  }
  return flat
}
