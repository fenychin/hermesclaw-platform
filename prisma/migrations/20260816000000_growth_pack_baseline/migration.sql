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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sequence_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prospects" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT NOT NULL,
    "subtitleStyle" JSONB NOT NULL,
    "watermark" TEXT,
    "intro" TEXT,
    "outro" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brand_kits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "render_profiles" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "workflowRunId" TEXT,
    "personaProfileId" TEXT NOT NULL,
    "storyboard" JSONB NOT NULL,
    "cta" TEXT NOT NULL DEFAULT '',
    "platformVariants" JSONB NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "video_scripts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shot_candidates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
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

-- RenameIndex
ALTER INDEX "AuditLog_targetType_targetId_idx" RENAME TO "AuditLog_targetType_targetId_createdAt_idx";
