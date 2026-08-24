/**
 * Growth Pack 行业实体 Zod 校验 schema（CC-1）
 *
 * 域：Industry Pack Layer（industry-packs/foreign-trade）
 * 物理：中央 Prisma 模型（prisma/schema.prisma），与 Inquiry/Quotation 一致
 * 迁移记录：Phase 5 底座剥离自 industry-pack-sdk 迁入（纯行业实体，
 * 底座 SDK 不再承载行业 schema）
 *
 * 三类归属标注（CC-1 强制）：
 *   - `runtime contract`：复用既有 event-contracts 契约，本文件不重复定义
 *   - `industry schema`：本文件定义的行业实体（下方 18 个）
 *   - `UI projection`：前端投影对象，不进契约、不进本文件
 *
 * 强制约束（ORRIX CC-1）：
 *   - VoiceProfile.consentRef 必填
 *   - RenderProfile.maxCostPerRun 必填
 *
 * 禁止影子表：本文件所有实体均为「行业 schema」，与既有 Runtime Contract
 * （TaskEnvelope / ActionReceipt / ExecutionEvent / ApprovalCheckpoint /
 *   EvaluationReport / ExecutionProposal）无字段重叠；重叠字段一律引用既有契约。
 */
import { z } from "zod"

// ─── 公共（对齐 event-contracts/shared 语义，不 import 跨域实现，仅枚举对齐） ───

const nonEmptyId = z.string().trim().min(1, "id 不能为空")
const workspaceId = nonEmptyId

/** 风险等级（与 event-contracts RiskLevelSchema 对齐：low|medium|high|critical） */
const riskLevel = z.enum(["low", "medium", "high", "critical"])

// ══════════════════════════════════════════════════════════════
// 获客配置（Outbound 侧）
// ══════════════════════════════════════════════════════════════

/**
 * IcpProfile —— 理想客户画像（industry schema）
 * 定义目标客户行业/国家/规模/岗位/排除条件。
 */
export const IcpProfileSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  industry: z.string().min(1),
  countries: z.array(z.string()).default([]),
  companySize: z.string().optional(),
  jobTitles: z.array(z.string()).default([]),
  exclusions: z.array(z.string()).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type IcpProfile = z.infer<typeof IcpProfileSchema>

/**
 * ComplianceProfile —— 合规配置（industry schema）
 * 频控 / 地区 / 压制名单摘要，获客任务创建时缺失即拒绝。
 */
export const ComplianceProfileSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  frequencyControl: z.record(z.string(), z.number()).default({}), // 地区→次/周期
  regions: z.array(z.string()).default([]),
  suppressionList: z.array(z.string()).default([]), // 压制名单（邮箱/域名）
  active: z.boolean().default(true),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type ComplianceProfile = z.infer<typeof ComplianceProfileSchema>

/**
 * SequenceTemplate —— 外展序列模板（industry schema）
 */
export const SequenceTemplateSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  steps: z.array(
    z.object({
      order: z.number().int().nonnegative(),
      subject: z.string(),
      body: z.string(),
      delayHours: z.number().int().nonnegative().default(0),
    }),
  ).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type SequenceTemplate = z.infer<typeof SequenceTemplateSchema>

// ══════════════════════════════════════════════════════════════
// 线索与草稿（Outbound 侧）
// ══════════════════════════════════════════════════════════════

/**
 * Prospect —— 线索（industry schema）
 * 状态：待审批 / 已联系 / 已回复 / 已压制（业务语义，非契约状态机）。
 */
export const ProspectSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  companyName: z.string().min(1),
  country: z.string().optional(),
  source: z.string(), // 来源连接器标识
  sourceEvidence: z.array(z.string()).default([]), // 来源证据引用
  score: z.number().min(0).max(100).optional(),
  status: z.enum(["pending", "contacted", "replied", "suppressed"]).default("pending"),
  workflowRunId: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type Prospect = z.infer<typeof ProspectSchema>

/**
 * ProspectAssessment —— 线索评分（industry schema）
 * 评分带理由 / 风险标签 / 证据引用 / 模型版本（可解释评分）。
 */
export const ProspectAssessmentSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  prospectId: nonEmptyId,
  score: z.number().min(0).max(100),
  reasoning: z.string().min(1),
  riskTags: z.array(z.string()).default([]),
  evidenceRefs: z.array(z.string()).default([]),
  modelVersion: z.string().min(1),
  createdAt: z.string().optional(),
})
export type ProspectAssessment = z.infer<typeof ProspectAssessmentSchema>

/**
 * OutreachDraft —— 外展草稿（industry schema）
 * AI 原文 vs 人工修改 diff 可审计。
 */
export const OutreachDraftSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  prospectId: nonEmptyId,
  subject: z.string().min(1),
  body: z.string().min(1),
  aiVersion: z.string().min(1), // AI 生成原文（不可变）
  humanEdited: z.string().optional(), // 人工修改后
  diff: z.string().optional(), // 差异快照
  evidenceRefs: z.array(z.string()).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type OutreachDraft = z.infer<typeof OutreachDraftSchema>

// ══════════════════════════════════════════════════════════════
// IP 与生产配置（Content Factory 侧）
// ══════════════════════════════════════════════════════════════

/**
 * PersonaProfile —— IP 人物（industry schema）
 * 企业 IP / 产品 IP / 老板 IP。
 */
export const PersonaProfileSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  type: z.enum(["enterprise", "product", "founder"]),
  name: z.string().min(1),
  avatar: z.string().optional(),
  styleTags: z.array(z.string()).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type PersonaProfile = z.infer<typeof PersonaProfileSchema>

/**
 * VoiceProfile —— 声音配置（industry schema）
 * ⚠️ consentRef 必填（本人授权凭证），缺失即拒绝合成并降级通用 TTS。
 */
export const VoiceProfileSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  /** 本人授权凭证（ORRIX CC-1 强制必填） */
  consentRef: z.string().min(1, "consentRef 为必填：声音克隆必须有本人授权凭证"),
  licenseStatus: z.enum(["verified", "unverified"]).default("unverified"),
  language: z.string().default("zh-CN"),
  quality: z.enum(["IVC", "PVC"]).default("IVC"), // IVC=即时克隆 / PVC=专业克隆
  audioAssetId: z.string().optional(), // 试音样本
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>

/**
 * BrandKit —— 品牌套件（industry schema）
 * 字幕样式 / 水印 / 片头片尾。
 */
export const BrandKitSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  subtitleStyle: z.record(z.string(), z.unknown()).default({}),
  watermark: z.string().optional(),
  intro: z.string().optional(), // 片头资产
  outro: z.string().optional(), // 片尾资产
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type BrandKit = z.infer<typeof BrandKitSchema>

/**
 * RenderProfile —— 视频模型路由（industry schema）
 * 全配置化路由，禁止硬编码模型；⚠️ maxCostPerRun 必填（成本熔断依据）。
 */
export const RenderProfileSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  name: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  tier: z.string().optional(),
  endpoint: z.string().optional(),
  fallbackChain: z.array(z.string()).default([]), // 降级 provider 链
  unitPrice: z.number().nonnegative().default(0),
  /** 单次运行成本上限（ORRIX CC-1 强制必填），超限熔断 */
  maxCostPerRun: z.number().positive("maxCostPerRun 为必填：成本熔断依据"),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type RenderProfile = z.infer<typeof RenderProfileSchema>

// ══════════════════════════════════════════════════════════════
// 生产资产（Content Factory 侧）
// ══════════════════════════════════════════════════════════════

/**
 * ReferenceAnalysis —— 反拆结果（industry schema）
 * 只抽取结构节奏，含 originalityCheck（版权红线硬门禁）。
 */
export const ReferenceAnalysisSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  workflowRunId: z.string().optional(),
  sourceUrl: z.string().optional(),
  licenseNote: z.string().min(1, "licenseNote 为必填：用途与授权声明"),
  hookTypes: z.array(z.string()).default([]),
  shotRhythm: z.array(z.number()).default([]), // 分镜节奏
  transcript: z.array(
    z.object({ start: z.number(), end: z.number(), text: z.string() }),
  ).default([]),
  /** 原创性检查：禁止复刻原台词原画面 */
  originalityCheck: z.boolean().default(true),
  createdAt: z.string().optional(),
})
export type ReferenceAnalysis = z.infer<typeof ReferenceAnalysisSchema>

/**
 * VideoScript —— 脚本/分镜（industry schema）
 * 台词带情绪/停顿标注 + 分镜表（镜号/Prompt/时长/产品图引用）+ 证据引用。
 */
export const VideoScriptSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  workflowRunId: z.string().optional(),
  personaProfileId: nonEmptyId,
  storyboard: z.array(
    z.object({
      shotId: z.string(),
      order: z.number().int().nonnegative(),
      prompt: z.string().min(1),
      durationSec: z.number().positive(),
      productAssetId: z.string().optional(),
      emotion: z.string().optional(),
      pause: z.string().optional(),
    }),
  ).min(1),
  cta: z.string().default(""),
  platformVariants: z.array(z.string()).default([]),
  evidenceRefs: z.array(z.string()).default([]),
  version: z.string().default("1"),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})
export type VideoScript = z.infer<typeof VideoScriptSchema>

/**
 * ShotCandidate —— 分镜候选（industry schema）
 * 每镜 candidatesPerShot 个候选，入库记录单价/成本。
 */
export const ShotCandidateSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  scriptId: nonEmptyId,
  shotId: z.string(),
  candidateIndex: z.number().int().nonnegative(),
  assetId: z.string(),
  provider: z.string(),
  cost: z.number().nonnegative().default(0),
  status: z.enum(["pending", "generated", "failed"]).default("generated"),
  createdAt: z.string().optional(),
})
export type ShotCandidate = z.infer<typeof ShotCandidateSchema>

/**
 * ShotSelection —— 抽卡选择（industry schema，ADR-001 D2 核心）
 * 每镜选 1，选择记录入审计（选择人/时间/理由选填）。
 * 注意：这是行业数据，不是审批决策状态——审批走既有二元 ApprovalCheckpoint 放行门。
 */
export const ShotSelectionSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  scriptId: nonEmptyId,
  shotId: z.string(),
  selectedCandidateId: nonEmptyId,
  selectedBy: z.string(),
  reason: z.string().optional(),
  selectedAt: z.string(),
})
export type ShotSelection = z.infer<typeof ShotSelectionSchema>

/**
 * VoiceTrack —— 音轨（industry schema）
 * 每镜音轨 + 精确毫秒时长（供 FFmpeg 对齐）。
 */
export const VoiceTrackSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  scriptId: nonEmptyId,
  shotId: z.string(),
  audioAssetId: z.string(),
  durationMs: z.number().int().nonnegative(),
  provider: z.string(),
  createdAt: z.string().optional(),
})
export type VoiceTrack = z.infer<typeof VoiceTrackSchema>

/**
 * MasterVideo —— 成片（industry schema）
 * FFmpeg 合成产物 + 9:16/16:9 变体 + 可复现参数。
 */
export const MasterVideoSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  workflowRunId: z.string().optional(),
  assetId: z.string(),
  durationSec: z.number().nonnegative(),
  variants: z.array(
    z.object({ ratio: z.string(), assetId: z.string() }),
  ).default([]),
  ffmpegParams: z.string().default(""), // 可复现审计
  coverImageId: z.string().optional(),
  createdAt: z.string().optional(),
})
export type MasterVideo = z.infer<typeof MasterVideoSchema>

/**
 * CoverImage —— 封面（industry schema）
 * 成片抽帧 + 标题排版多候选，抽卡选 1。
 */
export const CoverImageSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  masterVideoId: nonEmptyId,
  candidateIndex: z.number().int().nonnegative(),
  assetId: z.string(),
  selected: z.boolean().default(false),
  createdAt: z.string().optional(),
})
export type CoverImage = z.infer<typeof CoverImageSchema>

/**
 * PerformanceSnapshot —— 数据监控快照（industry schema）
 * 发布后 24h/72h/7d 拉取，Receipt 化后落库。
 */
export const PerformanceSnapshotSchema = z.object({
  id: nonEmptyId,
  workspaceId,
  workflowRunId: z.string().optional(),
  platform: z.enum(["TIKTOK", "YOUTUBE_SHORTS", "LINKEDIN", "X"]),
  snapshotAt: z.string(),
  interval: z.enum(["24h", "72h", "7d"]),
  views: z.number().int().nonnegative().default(0),
  completionRate: z.number().min(0).max(1).default(0),
  engagement: z.number().nonnegative().default(0),
  followers: z.number().int().nonnegative().default(0),
  conversions: z.number().int().nonnegative().default(0),
  createdAt: z.string().optional(),
})
export type PerformanceSnapshot = z.infer<typeof PerformanceSnapshotSchema>

// ─── 聚合导出（CC-1 契约测试用） ──────────────────────────────

export const GrowthIndustrySchemas = {
  IcpProfile: IcpProfileSchema,
  ComplianceProfile: ComplianceProfileSchema,
  SequenceTemplate: SequenceTemplateSchema,
  Prospect: ProspectSchema,
  ProspectAssessment: ProspectAssessmentSchema,
  OutreachDraft: OutreachDraftSchema,
  PersonaProfile: PersonaProfileSchema,
  VoiceProfile: VoiceProfileSchema,
  BrandKit: BrandKitSchema,
  RenderProfile: RenderProfileSchema,
  ReferenceAnalysis: ReferenceAnalysisSchema,
  VideoScript: VideoScriptSchema,
  ShotCandidate: ShotCandidateSchema,
  ShotSelection: ShotSelectionSchema,
  VoiceTrack: VoiceTrackSchema,
  MasterVideo: MasterVideoSchema,
  CoverImage: CoverImageSchema,
  PerformanceSnapshot: PerformanceSnapshotSchema,
} as const

/** 行业实体数量断言（18 个）——契约测试用 */
export const GROWTH_SCHEMA_COUNT = Object.keys(GrowthIndustrySchemas).length

// ══════════════════════════════════════════════════════════════
// 任务输入契约（CC-2）——TaskEnvelope.input 的行业侧 Zod 收窄
// —— 对齐 ADR-001 D1 修订后的 §2.2 输入契约
// —— 强制门禁：complianceProfileId 必填 / knowledgeEvidenceRefs ≥1
// ══════════════════════════════════════════════════════════════

/**
 * OutboundCampaignInput —— 获客任务 input 收窄（industry schema）
 * 缺 complianceProfileId / knowledgeEvidenceRefs 即拒绝（CC-2 负路径门禁）。
 */
export const OutboundCampaignInputSchema = z.object({
  requestedByRole: z.string().optional(),
  complianceProfileId: nonEmptyId,
  knowledgeEvidenceRefs: z.array(z.string().min(1)).min(1, "knowledgeEvidenceRefs 至少 1 条"),
  payload: z.object({
    campaignName: z.string().min(1),
    icpProfileId: nonEmptyId,
    sourcePolicyIds: z.array(z.string()).default([]),
    maxProspects: z.number().int().min(1).max(20, "MVP 上限 20"),
    channel: z.literal("EMAIL_TEST"),
    requireHumanApproval: z.literal(true),
  }),
})
export type OutboundCampaignInput = z.infer<typeof OutboundCampaignInputSchema>

/**
 * ContentFactoryInput —— 内容工厂任务 input 收窄（industry schema）
 * licenseNote 必填（授权声明）；knowledgeEvidenceRefs ≥1。
 */
export const ContentFactoryInputSchema = z.object({
  requestedByRole: z.string().optional(),
  complianceProfileId: nonEmptyId,
  reference: z.object({
    type: z.enum(["VIDEO_URL", "VIDEO_UPLOAD"]),
    sourceUrl: z.string().optional(),
    uploadedAssetId: z.string().optional(),
    licenseNote: z.string().min(1, "licenseNote 为必填：用途与授权声明"),
  }),
  ipContext: z.object({
    personaProfileId: nonEmptyId,
    voiceProfileId: z.string().optional(),
    productAssetIds: z.array(z.string()).default([]),
    knowledgeEvidenceRefs: z.array(z.string().min(1)).min(1, "knowledgeEvidenceRefs 至少 1 条"),
    brandKitId: nonEmptyId,
  }),
  production: z.object({
    targetDurationSec: z.number().positive().default(30),
    platforms: z.array(z.enum(["TIKTOK", "YOUTUBE_SHORTS", "LINKEDIN", "X"])).default([]),
    candidatesPerShot: z.number().int().min(1).default(3),
    renderProfileId: nonEmptyId,
    distributionMode: z.enum(["DRAFT_ONLY", "SEMI_AUTO", "AUTO_APPROVED"]).default("DRAFT_ONLY"),
  }),
})
export type ContentFactoryInput = z.infer<typeof ContentFactoryInputSchema>

