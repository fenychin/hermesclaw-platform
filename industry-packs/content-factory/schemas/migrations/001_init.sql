-- ORRIX OS content-factory 包建表 DDL（B3.2a 数据层）
-- 由 prisma migrate diff --from-empty --to-schema prisma/packs/content-factory.prisma 生成
-- 安装器按 schemaDeclarations / 本文件执行；可重复执行（IF NOT EXISTS）。
-- 归属 PostgreSQL schema: pack_content_factory；禁止外键指向底座 public 表。
-- 说明：IndustryPack（内容模板目录）为平台级资产，保留在底座 schema，不在此处。

CREATE SCHEMA IF NOT EXISTS "pack_content_factory";

-- CreateSchema

-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."persona_profiles" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."voice_profiles" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."brand_kits" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."products" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."assets" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."creative_templates" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."campaigns" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."creative_briefs" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."render_profiles" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."hot_reference_videos" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."reference_analyses" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."product_snapshots" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."generated_images" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."video_scripts" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."generation_jobs" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."shot_candidates" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."shot_selections" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."voice_tracks" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."master_videos" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."cover_images" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."performance_snapshots" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."publish_tasks" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."export_packages" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."performance_metrics" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."experiments" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."ai_correction_pairs" (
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
    CONSTRAINT "ai_correction_pairs_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."studio_template_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "studio_template_favorites_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."studio_media_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL DEFAULT 'image',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "studio_media_favorites_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."studio_template_stats" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "lastClickedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "studio_template_stats_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."compass_proposals" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "packageMode" TEXT NOT NULL,
    "industryId" TEXT NOT NULL DEFAULT '',
    "industryName" TEXT NOT NULL DEFAULT '',
    "surveyMode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "planMarkdown" TEXT NOT NULL,
    "submissionJson" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "fallbackUsed" BOOLEAN NOT NULL DEFAULT false,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "compass_proposals_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."icp_profiles" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."compliance_profiles" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."sequence_templates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "sequence_templates_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_content_factory"."prospects" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."prospect_assessments" (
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
CREATE TABLE IF NOT EXISTS "pack_content_factory"."outreach_drafts" (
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
-- CreateIndex
CREATE INDEX IF NOT EXISTS "persona_profiles_workspaceId_idx" ON "pack_content_factory"."persona_profiles"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "voice_profiles_workspaceId_idx" ON "pack_content_factory"."voice_profiles"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "brand_kits_workspaceId_idx" ON "pack_content_factory"."brand_kits"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "products_workspaceId_idx" ON "pack_content_factory"."products"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "products_brandKitId_idx" ON "pack_content_factory"."products"("brandKitId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "assets_workspaceId_idx" ON "pack_content_factory"."assets"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "assets_brandKitId_idx" ON "pack_content_factory"."assets"("brandKitId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "assets_productId_idx" ON "pack_content_factory"."assets"("productId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_templates_workspaceId_idx" ON "pack_content_factory"."creative_templates"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_templates_industryPackId_idx" ON "pack_content_factory"."creative_templates"("industryPackId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_templates_status_idx" ON "pack_content_factory"."creative_templates"("status");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "creative_templates_workspaceId_code_key" ON "pack_content_factory"."creative_templates"("workspaceId", "code");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaigns_workspaceId_idx" ON "pack_content_factory"."campaigns"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaigns_brandKitId_idx" ON "pack_content_factory"."campaigns"("brandKitId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaigns_industryPackId_idx" ON "pack_content_factory"."campaigns"("industryPackId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "campaigns_status_idx" ON "pack_content_factory"."campaigns"("status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_briefs_workspaceId_idx" ON "pack_content_factory"."creative_briefs"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_briefs_campaignId_idx" ON "pack_content_factory"."creative_briefs"("campaignId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "creative_briefs_status_idx" ON "pack_content_factory"."creative_briefs"("status");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "creative_briefs_campaignId_briefNo_key" ON "pack_content_factory"."creative_briefs"("campaignId", "briefNo");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "render_profiles_workspaceId_idx" ON "pack_content_factory"."render_profiles"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_platform_capturedAt_idx" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "platform", "capturedAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_region_capturedAt_idx" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "region", "capturedAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_category_capturedAt_idx" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "category", "capturedAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_hookType_idx" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "hookType");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_views_idx" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "views");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "hot_reference_videos_workspaceId_platform_videoId_key" ON "pack_content_factory"."hot_reference_videos"("workspaceId", "platform", "videoId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "reference_analyses_workspaceId_idx" ON "pack_content_factory"."reference_analyses"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "reference_analyses_workflowRunId_idx" ON "pack_content_factory"."reference_analyses"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "product_snapshots_workspaceId_idx" ON "pack_content_factory"."product_snapshots"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "product_snapshots_workflowRunId_idx" ON "pack_content_factory"."product_snapshots"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generated_images_workspaceId_idx" ON "pack_content_factory"."generated_images"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generated_images_workflowRunId_idx" ON "pack_content_factory"."generated_images"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generated_images_workspaceId_selected_idx" ON "pack_content_factory"."generated_images"("workspaceId", "selected");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "video_scripts_workspaceId_idx" ON "pack_content_factory"."video_scripts"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "video_scripts_workflowRunId_idx" ON "pack_content_factory"."video_scripts"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "video_scripts_briefId_idx" ON "pack_content_factory"."video_scripts"("briefId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "video_scripts_campaignId_idx" ON "pack_content_factory"."video_scripts"("campaignId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generation_jobs_workspaceId_status_idx" ON "pack_content_factory"."generation_jobs"("workspaceId", "status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generation_jobs_scriptId_idx" ON "pack_content_factory"."generation_jobs"("scriptId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "generation_jobs_status_deadlineAt_idx" ON "pack_content_factory"."generation_jobs"("status", "deadlineAt");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "generation_jobs_workspaceId_idempotencyKey_key" ON "pack_content_factory"."generation_jobs"("workspaceId", "idempotencyKey");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "shot_candidates_workspaceId_scriptId_idx" ON "pack_content_factory"."shot_candidates"("workspaceId", "scriptId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "shot_selections_workspaceId_scriptId_idx" ON "pack_content_factory"."shot_selections"("workspaceId", "scriptId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "voice_tracks_workspaceId_scriptId_idx" ON "pack_content_factory"."voice_tracks"("workspaceId", "scriptId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "master_videos_workspaceId_idx" ON "pack_content_factory"."master_videos"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "master_videos_workflowRunId_idx" ON "pack_content_factory"."master_videos"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "cover_images_workspaceId_masterVideoId_idx" ON "pack_content_factory"."cover_images"("workspaceId", "masterVideoId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "performance_snapshots_workspaceId_platform_idx" ON "pack_content_factory"."performance_snapshots"("workspaceId", "platform");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "performance_snapshots_workflowRunId_idx" ON "pack_content_factory"."performance_snapshots"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "publish_tasks_workspaceId_status_idx" ON "pack_content_factory"."publish_tasks"("workspaceId", "status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "publish_tasks_workspaceId_campaignId_idx" ON "pack_content_factory"."publish_tasks"("workspaceId", "campaignId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "publish_tasks_scriptId_idx" ON "pack_content_factory"."publish_tasks"("scriptId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "publish_tasks_brandKitId_idx" ON "pack_content_factory"."publish_tasks"("brandKitId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "export_packages_workspaceId_publishTaskId_idx" ON "pack_content_factory"."export_packages"("workspaceId", "publishTaskId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "performance_metrics_workspaceId_idx" ON "pack_content_factory"."performance_metrics"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "performance_metrics_workspaceId_publishTaskId_idx" ON "pack_content_factory"."performance_metrics"("workspaceId", "publishTaskId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "performance_metrics_publishTaskId_idx" ON "pack_content_factory"."performance_metrics"("publishTaskId");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "performance_metrics_publishTaskId_metricDate_source_key" ON "pack_content_factory"."performance_metrics"("publishTaskId", "metricDate", "source");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "experiments_workspaceId_campaignId_idx" ON "pack_content_factory"."experiments"("workspaceId", "campaignId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "experiments_workspaceId_status_idx" ON "pack_content_factory"."experiments"("workspaceId", "status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_correction_pairs_workspaceId_idx" ON "pack_content_factory"."ai_correction_pairs"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_correction_pairs_projectId_status_idx" ON "pack_content_factory"."ai_correction_pairs"("projectId", "status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_correction_pairs_conversationId_idx" ON "pack_content_factory"."ai_correction_pairs"("conversationId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_correction_pairs_createdAt_idx" ON "pack_content_factory"."ai_correction_pairs"("createdAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "studio_template_favorites_workspaceId_userId_idx" ON "pack_content_factory"."studio_template_favorites"("workspaceId", "userId");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "studio_template_favorites_workspaceId_userId_templateId_key" ON "pack_content_factory"."studio_template_favorites"("workspaceId", "userId", "templateId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "studio_media_favorites_workspaceId_userId_idx" ON "pack_content_factory"."studio_media_favorites"("workspaceId", "userId");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "studio_media_favorites_workspaceId_userId_assetId_key" ON "pack_content_factory"."studio_media_favorites"("workspaceId", "userId", "assetId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "studio_template_stats_workspaceId_idx" ON "pack_content_factory"."studio_template_stats"("workspaceId");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "studio_template_stats_workspaceId_templateId_key" ON "pack_content_factory"."studio_template_stats"("workspaceId", "templateId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "compass_proposals_workspaceId_createdAt_idx" ON "pack_content_factory"."compass_proposals"("workspaceId", "createdAt" DESC);
-- CreateIndex
CREATE INDEX IF NOT EXISTS "compass_proposals_projectId_idx" ON "pack_content_factory"."compass_proposals"("projectId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "icp_profiles_workspaceId_idx" ON "pack_content_factory"."icp_profiles"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "compliance_profiles_workspaceId_idx" ON "pack_content_factory"."compliance_profiles"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "sequence_templates_workspaceId_idx" ON "pack_content_factory"."sequence_templates"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "prospects_workspaceId_status_idx" ON "pack_content_factory"."prospects"("workspaceId", "status");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "prospects_workflowRunId_idx" ON "pack_content_factory"."prospects"("workflowRunId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "prospect_assessments_workspaceId_prospectId_idx" ON "pack_content_factory"."prospect_assessments"("workspaceId", "prospectId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "outreach_drafts_workspaceId_prospectId_idx" ON "pack_content_factory"."outreach_drafts"("workspaceId", "prospectId");

