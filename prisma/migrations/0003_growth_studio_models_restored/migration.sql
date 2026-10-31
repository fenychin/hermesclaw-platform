-- 2026-11-01 【底座漂移收口】营销工作室（growth / content-factory）底座模型建表
-- 背景：B3.2c 删除点恢复的 35 张工作区级底座模型（schema.prisma）此前无对应迁移，
--   全新环境 deploy 后缺表。本文件按 schema↔migrations 差量生成（prisma migrate diff），
--   含 10 张既有表的 JSONB 默认值对齐；additive only，无数据回填需求。
-- AlterTable
ALTER TABLE "CronContinuitySnapshot" ALTER COLUMN "contextPayload" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "HarnessProposal" ALTER COLUMN "evidence" SET DEFAULT '[]',
ALTER COLUMN "affectedAgents" SET DEFAULT '[]';

-- AlterTable
ALTER TABLE "HermesCognitiveSession" ALTER COLUMN "inputContext" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "OrchestrationSession" ALTER COLUMN "inputContext" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "RuntimeBinding" ALTER COLUMN "routingPolicy" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "StepRun" ALTER COLUMN "inputData" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "SubAgentTask" ALTER COLUMN "inputData" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "WorkflowRun" ALTER COLUMN "inputContext" SET DEFAULT '{}',
ALTER COLUMN "stepLogs" SET DEFAULT '[]';

-- AlterTable
ALTER TABLE "search_cache_entry" ALTER COLUMN "qualityJson" SET DEFAULT '{}';

-- AlterTable
ALTER TABLE "search_task" ALTER COLUMN "targetJson" SET DEFAULT '{}',
ALTER COLUMN "planJson" SET DEFAULT '{}';

-- CreateTable
CREATE TABLE "icp_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industry" TEXT NOT NULL,
    "countries" JSONB NOT NULL,
    "companySize" TEXT,
    "jobTitles" JSONB NOT NULL,
    "exclusions" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "icp_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "frequencyControl" JSONB NOT NULL,
    "regions" JSONB NOT NULL,
    "suppressionList" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "compliance_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sequence_templates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sequence_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prospects" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "country" TEXT,
    "contactEmail" TEXT,
    "contactName" TEXT,
    "source" TEXT NOT NULL,
    "sourceEvidence" JSONB NOT NULL,
    "score" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "workflowRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prospects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prospect_assessments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "reasoning" TEXT NOT NULL,
    "riskTags" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prospect_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outreach_drafts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "aiVersion" TEXT NOT NULL,
    "humanEdited" TEXT,
    "diff" TEXT,
    "evidenceRefs" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "persona_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar" TEXT,
    "styleTags" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "persona_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "consentRef" TEXT NOT NULL,
    "licenseStatus" TEXT NOT NULL DEFAULT 'unverified',
    "language" TEXT NOT NULL DEFAULT 'zh-CN',
    "quality" TEXT NOT NULL DEFAULT 'IVC',
    "audioAssetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_kits" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "targetMarkets" JSONB,
    "toneOfVoice" TEXT,
    "primaryColor" TEXT,
    "secondaryColor" TEXT,
    "logoUrl" TEXT,
    "disallowedTerms" JSONB,
    "sensitiveClaims" JSONB,
    "complianceNotes" TEXT,
    "defaultLocale" TEXT,
    "multiLanguageRules" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "subtitleStyle" JSONB NOT NULL,
    "watermark" TEXT,
    "intro" TEXT,
    "outro" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brand_kits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandKitId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT,
    "category" TEXT,
    "productUrl" TEXT,
    "priceRange" TEXT,
    "sellingPoints" JSONB NOT NULL DEFAULT '[]',
    "targetUsers" JSONB NOT NULL DEFAULT '[]',
    "useCases" JSONB NOT NULL DEFAULT '[]',
    "cta" TEXT,
    "regionLanguage" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandKitId" TEXT,
    "productId" TEXT,
    "fileName" TEXT NOT NULL,
    "fileType" TEXT,
    "fileSize" INTEGER,
    "fileUrl" TEXT,
    "purpose" TEXT,
    "source" TEXT,
    "licenseStatus" TEXT NOT NULL DEFAULT 'undecided',
    "licenseNote" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creative_templates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "industryPackId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "objective" TEXT,
    "channels" JSONB NOT NULL DEFAULT '[]',
    "aspectRatio" TEXT,
    "durationSec" INTEGER,
    "coverAssetId" TEXT,
    "requiredSlots" JSONB NOT NULL DEFAULT '[]',
    "optionalSlots" JSONB NOT NULL DEFAULT '[]',
    "outputContract" JSONB NOT NULL,
    "policy" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "isSystemTemplate" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "creative_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandKitId" TEXT NOT NULL,
    "industryPackId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "businessGoal" TEXT NOT NULL,
    "targetAudience" TEXT,
    "productIds" JSONB NOT NULL DEFAULT '[]',
    "channels" JSONB NOT NULL DEFAULT '[]',
    "locale" TEXT,
    "budgetRange" TEXT,
    "deadline" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creative_briefs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "productId" TEXT,
    "templateId" TEXT,
    "briefNo" INTEGER NOT NULL,
    "creativeAngle" TEXT NOT NULL,
    "hook" TEXT,
    "keyMessage" TEXT,
    "proof" TEXT,
    "cta" TEXT,
    "riskNotes" TEXT,
    "channelSpec" JSONB,
    "strategyOutput" JSONB,
    "strategyProvider" TEXT,
    "strategyProviderVersion" TEXT,
    "inputProductVersion" INTEGER,
    "inputBrandKitVersion" INTEGER,
    "templateVersion" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "complianceResult" JSONB,
    "createdBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "creative_briefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "render_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "tier" TEXT,
    "endpoint" TEXT,
    "fallbackChain" JSONB NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "maxCostPerRun" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "render_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hot_reference_videos" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "creatorHandle" TEXT,
    "region" TEXT NOT NULL DEFAULT 'US',
    "category" TEXT NOT NULL DEFAULT 'general',
    "locale" TEXT NOT NULL DEFAULT 'en',
    "hookType" TEXT,
    "durationSec" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "views" BIGINT NOT NULL DEFAULT 0,
    "likes" BIGINT NOT NULL DEFAULT 0,
    "comments" BIGINT NOT NULL DEFAULT 0,
    "shares" BIGINT NOT NULL DEFAULT 0,
    "engagementRate" DOUBLE PRECISION,
    "trendScore" DOUBLE PRECISION,
    "replicaCount" INTEGER NOT NULL DEFAULT 0,
    "replicaSuccessCount" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "coverUrl" TEXT,
    "videoUrl" TEXT,
    "videoArchiveStatus" TEXT NOT NULL DEFAULT 'none',
    "videoArchiveError" TEXT,
    "intro" TEXT,
    "scenario" TEXT,
    "promptHint" TEXT,
    "credits" INTEGER NOT NULL DEFAULT 75,

    CONSTRAINT "hot_reference_videos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reference_analyses" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "sourceUrl" TEXT,
    "licenseNote" TEXT NOT NULL,
    "hookTypes" JSONB NOT NULL,
    "shotRhythm" JSONB NOT NULL,
    "transcript" JSONB NOT NULL,
    "subtitleStyle" TEXT,
    "bgmEmotion" TEXT,
    "ctaPattern" TEXT,
    "coverElements" JSONB NOT NULL,
    "originalityCheck" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reference_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_snapshots" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "sourceUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "price" TEXT NOT NULL DEFAULT '',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "sellingPoints" JSONB NOT NULL,
    "promoInfo" JSONB,
    "reviewSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generated_images" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "prompt" TEXT NOT NULL,
    "negativePrompt" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "aspectRatio" TEXT NOT NULL DEFAULT '1:1',
    "resolution" TEXT NOT NULL DEFAULT '1024x1024',
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'generated',
    "assetId" TEXT NOT NULL,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generated_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_scripts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "personaProfileId" TEXT NOT NULL,
    "storyboard" JSONB NOT NULL,
    "cta" TEXT NOT NULL DEFAULT '',
    "platformVariants" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "campaignId" TEXT,
    "briefId" TEXT,
    "templateId" TEXT,
    "productId" TEXT,
    "brandKitId" TEXT,
    "language" TEXT,
    "title" TEXT,
    "voiceover" TEXT,
    "captions" JSONB,
    "publishCopy" TEXT,
    "tags" JSONB,
    "reviewNotes" TEXT,
    "status" TEXT,
    "targetDurationSec" INTEGER,
    "scriptProvider" TEXT,
    "scriptProviderVersion" TEXT,
    "referenceAnalysisSnapshot" JSONB,

    CONSTRAINT "video_scripts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "generation_jobs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT,
    "scriptId" TEXT,
    "shotId" TEXT,
    "templateId" TEXT,
    "templateVersion" INTEGER,
    "jobType" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "costEstimate" DOUBLE PRECISION,
    "actualCost" DOUBLE PRECISION,
    "outputAssetIds" JSONB NOT NULL DEFAULT '[]',
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "deadlineAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "generation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shot_candidates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scriptId" TEXT NOT NULL,
    "shotId" TEXT NOT NULL,
    "candidateIndex" INTEGER NOT NULL,
    "assetId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'generated',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shot_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shot_selections" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scriptId" TEXT NOT NULL,
    "shotId" TEXT NOT NULL,
    "selectedCandidateId" TEXT NOT NULL,
    "selectedBy" TEXT NOT NULL,
    "reason" TEXT,
    "selectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shot_selections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_tracks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scriptId" TEXT NOT NULL,
    "shotId" TEXT NOT NULL,
    "audioAssetId" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "master_videos" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "assetId" TEXT NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "variants" JSONB NOT NULL,
    "ffmpegParams" TEXT NOT NULL DEFAULT '',
    "coverImageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "master_videos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cover_images" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "masterVideoId" TEXT NOT NULL,
    "candidateIndex" INTEGER NOT NULL,
    "assetId" TEXT NOT NULL,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cover_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "performance_snapshots" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "platform" TEXT NOT NULL,
    "snapshotAt" TIMESTAMP(3) NOT NULL,
    "interval" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "completionRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "engagement" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "followers" INTEGER NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "performance_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_tasks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT,
    "scriptId" TEXT,
    "brandKitId" TEXT,
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtags" JSONB NOT NULL DEFAULT '[]',
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "channel" TEXT NOT NULL DEFAULT 'export',
    "scheduledAt" TIMESTAMP(3),
    "coverAssetId" TEXT,
    "contentAssetIds" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvalCheckpointId" TEXT,
    "approvalRevision" INTEGER NOT NULL DEFAULT 1,
    "exportPackageUrl" TEXT,
    "externalReference" JSONB,
    "failureReason" JSONB,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publish_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_packages" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "publishTaskId" TEXT NOT NULL,
    "bundleKey" TEXT NOT NULL,
    "bundleUrl" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "export_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "performance_metrics" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "publishTaskId" TEXT NOT NULL,
    "metricDate" DATE NOT NULL,
    "impressions" INTEGER NOT NULL,
    "views" INTEGER,
    "watch3sRate" DOUBLE PRECISION,
    "completionRate" DOUBLE PRECISION,
    "clicks" INTEGER,
    "ctr" DOUBLE PRECISION,
    "engagements" INTEGER,
    "leads" INTEGER,
    "conversions" INTEGER,
    "revenue" DOUBLE PRECISION,
    "source" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "attribution" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "performance_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "primaryMetric" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "variants" JSONB NOT NULL,
    "winningVariantId" TEXT,
    "decisionReason" TEXT,
    "retrospective" JSONB,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "experiments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiCorrectionPair" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'web',
    "customerQuestion" TEXT NOT NULL,
    "aiDraft" TEXT,
    "humanReply" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "distilledSkillDraftId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiCorrectionPair_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_template_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_template_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_media_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL DEFAULT 'image',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_media_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_template_stats" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "lastClickedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "studio_template_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "icp_profiles_workspaceId_idx" ON "icp_profiles"("workspaceId");

-- CreateIndex
CREATE INDEX "compliance_profiles_workspaceId_idx" ON "compliance_profiles"("workspaceId");

-- CreateIndex
CREATE INDEX "sequence_templates_workspaceId_idx" ON "sequence_templates"("workspaceId");

-- CreateIndex
CREATE INDEX "prospects_workspaceId_status_idx" ON "prospects"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "prospects_workflowRunId_idx" ON "prospects"("workflowRunId");

-- CreateIndex
CREATE INDEX "prospect_assessments_workspaceId_prospectId_idx" ON "prospect_assessments"("workspaceId", "prospectId");

-- CreateIndex
CREATE INDEX "outreach_drafts_workspaceId_prospectId_idx" ON "outreach_drafts"("workspaceId", "prospectId");

-- CreateIndex
CREATE INDEX "persona_profiles_workspaceId_idx" ON "persona_profiles"("workspaceId");

-- CreateIndex
CREATE INDEX "voice_profiles_workspaceId_idx" ON "voice_profiles"("workspaceId");

-- CreateIndex
CREATE INDEX "brand_kits_workspaceId_idx" ON "brand_kits"("workspaceId");

-- CreateIndex
CREATE INDEX "products_workspaceId_idx" ON "products"("workspaceId");

-- CreateIndex
CREATE INDEX "products_brandKitId_idx" ON "products"("brandKitId");

-- CreateIndex
CREATE INDEX "assets_workspaceId_idx" ON "assets"("workspaceId");

-- CreateIndex
CREATE INDEX "assets_brandKitId_idx" ON "assets"("brandKitId");

-- CreateIndex
CREATE INDEX "assets_productId_idx" ON "assets"("productId");

-- CreateIndex
CREATE INDEX "creative_templates_workspaceId_idx" ON "creative_templates"("workspaceId");

-- CreateIndex
CREATE INDEX "creative_templates_industryPackId_idx" ON "creative_templates"("industryPackId");

-- CreateIndex
CREATE INDEX "creative_templates_status_idx" ON "creative_templates"("status");

-- CreateIndex
CREATE UNIQUE INDEX "creative_templates_workspaceId_code_key" ON "creative_templates"("workspaceId", "code");

-- CreateIndex
CREATE INDEX "campaigns_workspaceId_idx" ON "campaigns"("workspaceId");

-- CreateIndex
CREATE INDEX "campaigns_brandKitId_idx" ON "campaigns"("brandKitId");

-- CreateIndex
CREATE INDEX "campaigns_industryPackId_idx" ON "campaigns"("industryPackId");

-- CreateIndex
CREATE INDEX "campaigns_status_idx" ON "campaigns"("status");

-- CreateIndex
CREATE INDEX "creative_briefs_workspaceId_idx" ON "creative_briefs"("workspaceId");

-- CreateIndex
CREATE INDEX "creative_briefs_campaignId_idx" ON "creative_briefs"("campaignId");

-- CreateIndex
CREATE INDEX "creative_briefs_status_idx" ON "creative_briefs"("status");

-- CreateIndex
CREATE UNIQUE INDEX "creative_briefs_campaignId_briefNo_key" ON "creative_briefs"("campaignId", "briefNo");

-- CreateIndex
CREATE INDEX "render_profiles_workspaceId_idx" ON "render_profiles"("workspaceId");

-- CreateIndex
CREATE INDEX "hot_reference_videos_workspaceId_platform_capturedAt_idx" ON "hot_reference_videos"("workspaceId", "platform", "capturedAt");

-- CreateIndex
CREATE INDEX "hot_reference_videos_workspaceId_region_capturedAt_idx" ON "hot_reference_videos"("workspaceId", "region", "capturedAt");

-- CreateIndex
CREATE INDEX "hot_reference_videos_workspaceId_category_capturedAt_idx" ON "hot_reference_videos"("workspaceId", "category", "capturedAt");

-- CreateIndex
CREATE INDEX "hot_reference_videos_workspaceId_hookType_idx" ON "hot_reference_videos"("workspaceId", "hookType");

-- CreateIndex
CREATE INDEX "hot_reference_videos_workspaceId_views_idx" ON "hot_reference_videos"("workspaceId", "views");

-- CreateIndex
CREATE UNIQUE INDEX "hot_reference_videos_workspaceId_platform_videoId_key" ON "hot_reference_videos"("workspaceId", "platform", "videoId");

-- CreateIndex
CREATE INDEX "reference_analyses_workspaceId_idx" ON "reference_analyses"("workspaceId");

-- CreateIndex
CREATE INDEX "reference_analyses_workflowRunId_idx" ON "reference_analyses"("workflowRunId");

-- CreateIndex
CREATE INDEX "product_snapshots_workspaceId_idx" ON "product_snapshots"("workspaceId");

-- CreateIndex
CREATE INDEX "product_snapshots_workflowRunId_idx" ON "product_snapshots"("workflowRunId");

-- CreateIndex
CREATE INDEX "generated_images_workspaceId_idx" ON "generated_images"("workspaceId");

-- CreateIndex
CREATE INDEX "generated_images_workflowRunId_idx" ON "generated_images"("workflowRunId");

-- CreateIndex
CREATE INDEX "generated_images_workspaceId_selected_idx" ON "generated_images"("workspaceId", "selected");

-- CreateIndex
CREATE INDEX "video_scripts_workspaceId_idx" ON "video_scripts"("workspaceId");

-- CreateIndex
CREATE INDEX "video_scripts_workflowRunId_idx" ON "video_scripts"("workflowRunId");

-- CreateIndex
CREATE INDEX "video_scripts_briefId_idx" ON "video_scripts"("briefId");

-- CreateIndex
CREATE INDEX "video_scripts_campaignId_idx" ON "video_scripts"("campaignId");

-- CreateIndex
CREATE INDEX "generation_jobs_workspaceId_status_idx" ON "generation_jobs"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "generation_jobs_scriptId_idx" ON "generation_jobs"("scriptId");

-- CreateIndex
CREATE INDEX "generation_jobs_status_deadlineAt_idx" ON "generation_jobs"("status", "deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_workspaceId_idempotencyKey_key" ON "generation_jobs"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "shot_candidates_workspaceId_scriptId_idx" ON "shot_candidates"("workspaceId", "scriptId");

-- CreateIndex
CREATE INDEX "shot_selections_workspaceId_scriptId_idx" ON "shot_selections"("workspaceId", "scriptId");

-- CreateIndex
CREATE INDEX "voice_tracks_workspaceId_scriptId_idx" ON "voice_tracks"("workspaceId", "scriptId");

-- CreateIndex
CREATE INDEX "master_videos_workspaceId_idx" ON "master_videos"("workspaceId");

-- CreateIndex
CREATE INDEX "master_videos_workflowRunId_idx" ON "master_videos"("workflowRunId");

-- CreateIndex
CREATE INDEX "cover_images_workspaceId_masterVideoId_idx" ON "cover_images"("workspaceId", "masterVideoId");

-- CreateIndex
CREATE INDEX "performance_snapshots_workspaceId_platform_idx" ON "performance_snapshots"("workspaceId", "platform");

-- CreateIndex
CREATE INDEX "performance_snapshots_workflowRunId_idx" ON "performance_snapshots"("workflowRunId");

-- CreateIndex
CREATE INDEX "publish_tasks_workspaceId_status_idx" ON "publish_tasks"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "publish_tasks_workspaceId_campaignId_idx" ON "publish_tasks"("workspaceId", "campaignId");

-- CreateIndex
CREATE INDEX "publish_tasks_scriptId_idx" ON "publish_tasks"("scriptId");

-- CreateIndex
CREATE INDEX "publish_tasks_brandKitId_idx" ON "publish_tasks"("brandKitId");

-- CreateIndex
CREATE INDEX "export_packages_workspaceId_publishTaskId_idx" ON "export_packages"("workspaceId", "publishTaskId");

-- CreateIndex
CREATE INDEX "performance_metrics_workspaceId_idx" ON "performance_metrics"("workspaceId");

-- CreateIndex
CREATE INDEX "performance_metrics_workspaceId_publishTaskId_idx" ON "performance_metrics"("workspaceId", "publishTaskId");

-- CreateIndex
CREATE INDEX "performance_metrics_publishTaskId_idx" ON "performance_metrics"("publishTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "performance_metrics_publishTaskId_metricDate_source_key" ON "performance_metrics"("publishTaskId", "metricDate", "source");

-- CreateIndex
CREATE INDEX "experiments_workspaceId_campaignId_idx" ON "experiments"("workspaceId", "campaignId");

-- CreateIndex
CREATE INDEX "experiments_workspaceId_status_idx" ON "experiments"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_workspaceId_idx" ON "AiCorrectionPair"("workspaceId");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_projectId_status_idx" ON "AiCorrectionPair"("projectId", "status");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_conversationId_idx" ON "AiCorrectionPair"("conversationId");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_createdAt_idx" ON "AiCorrectionPair"("createdAt");

-- CreateIndex
CREATE INDEX "studio_template_favorites_workspaceId_userId_idx" ON "studio_template_favorites"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_template_favorites_workspaceId_userId_templateId_key" ON "studio_template_favorites"("workspaceId", "userId", "templateId");

-- CreateIndex
CREATE INDEX "studio_media_favorites_workspaceId_userId_idx" ON "studio_media_favorites"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_media_favorites_workspaceId_userId_assetId_key" ON "studio_media_favorites"("workspaceId", "userId", "assetId");

-- CreateIndex
CREATE INDEX "studio_template_stats_workspaceId_idx" ON "studio_template_stats"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_template_stats_workspaceId_templateId_key" ON "studio_template_stats"("workspaceId", "templateId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_domains_domainId_key" ON "knowledge_domains"("domainId");

