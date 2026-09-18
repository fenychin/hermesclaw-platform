-- VideoScript content-factory domain extension (Prompt 4 / M3-A: script,
-- storyboard and reference-analysis layer). All 17 columns are nullable so
-- existing workflow-domain rows stay untouched; domain discrimination is via
-- status/campaignId (NULL status => workflow domain). Storyboard shot rows
-- remain inside the storyboard JSONB column (whole-table replacement, same
-- pattern as M2-B editStoryboard). referenceAnalysisSnapshot stores the
-- pure-function ReferenceAnalysis output (hookType / narrativeStructure /
-- shotRhythm / ctaPattern / adaptationConstraints). No FK on purpose: nullable
-- traceability anchors on a cross-domain shared table, referential integrity
-- checked at the service layer (same decision rationale as creative_briefs
-- optional anchors, but without FK because workflow-domain rows leave all of
-- these NULL and RESTRICT FKs would complicate the shared-table model).
-- ASCII-only comments by design (Prisma 7 SQL parser misaligns byte offsets on
-- multi-byte characters).

-- AlterTable
ALTER TABLE "video_scripts" ADD COLUMN "campaignId" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "briefId" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "templateId" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "productId" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "brandKitId" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "language" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "title" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "voiceover" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "captions" JSONB;
ALTER TABLE "video_scripts" ADD COLUMN "publishCopy" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "tags" JSONB;
ALTER TABLE "video_scripts" ADD COLUMN "reviewNotes" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "status" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "targetDurationSec" INTEGER;
ALTER TABLE "video_scripts" ADD COLUMN "scriptProvider" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "scriptProviderVersion" TEXT;
ALTER TABLE "video_scripts" ADD COLUMN "referenceAnalysisSnapshot" JSONB;

-- CreateIndex
CREATE INDEX "video_scripts_briefId_idx" ON "video_scripts"("briefId");

-- CreateIndex
CREATE INDEX "video_scripts_campaignId_idx" ON "video_scripts"("campaignId");
