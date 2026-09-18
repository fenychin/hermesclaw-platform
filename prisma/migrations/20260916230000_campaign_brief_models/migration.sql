-- Campaign & CreativeBrief models (Prompt 3 / M2-B: campaign & strategy layer)
-- Data rule: a Campaign must reference a BrandKit and an IndustryPack (FK
-- RESTRICT). productIds is a JSON string[] (one or more products), validated at
-- the service layer - no FK, consistent with the channels JSON style. Campaign
-- status follows a 9-state machine; assertTransition at the service layer is
-- the single write entry (frontend is read-only, R1). CreativeBrief rows are
-- anchored to their campaign (FK RESTRICT); templateId/productId are optional
-- traceability anchors (RESTRICT, no physical deletes in this codebase).
-- Traceability: four version snapshots (inputProductVersion /
-- inputBrandKitVersion / templateVersion / strategyProviderVersion) prepare the
-- GenerationReceipt plane (P5). No workspaceId FK on purpose (same baseline
-- decision as products).
-- ASCII-only comments by design (Prisma 7 SQL parser misaligns byte offsets on
-- multi-byte characters).

CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandKitId" TEXT NOT NULL,
    "industryPackId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "businessGoal" TEXT NOT NULL,
    "targetAudience" TEXT,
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

-- CreateIndex
CREATE INDEX "campaigns_workspaceId_idx" ON "campaigns"("workspaceId");

-- CreateIndex
CREATE INDEX "campaigns_brandKitId_idx" ON "campaigns"("brandKitId");

-- CreateIndex
CREATE INDEX "campaigns_industryPackId_idx" ON "campaigns"("industryPackId");

-- CreateIndex
CREATE INDEX "campaigns_status_idx" ON "campaigns"("status");

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "brand_kits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_industryPackId_fkey" FOREIGN KEY ("industryPackId") REFERENCES "industry_packs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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

-- CreateIndex
CREATE UNIQUE INDEX "creative_briefs_campaignId_briefNo_key" ON "creative_briefs"("campaignId", "briefNo");

-- CreateIndex
CREATE INDEX "creative_briefs_workspaceId_idx" ON "creative_briefs"("workspaceId");

-- CreateIndex
CREATE INDEX "creative_briefs_campaignId_idx" ON "creative_briefs"("campaignId");

-- CreateIndex
CREATE INDEX "creative_briefs_status_idx" ON "creative_briefs"("status");

-- AddForeignKey
ALTER TABLE "creative_briefs" ADD CONSTRAINT "creative_briefs_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_briefs" ADD CONSTRAINT "creative_briefs_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "creative_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_briefs" ADD CONSTRAINT "creative_briefs_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
