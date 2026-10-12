-- Template contract models (Prompt 2 / M2-A: template & industry pack layer)
-- Data rule: a CreativeTemplate must belong to an IndustryPack; the pack cannot
-- be deleted while templates reference it (FK RESTRICT). requiredSlots /
-- optionalSlots / outputContract / policy are structured JSON contracts, never
-- free-form prompt text. coverAssetId FK is optional and SET NULL on asset
-- removal. No workspaceId FK on purpose (same baseline decision as products).
-- ASCII-only comments by design (Prisma 7 SQL parser misaligns byte offsets on
-- multi-byte characters).

CREATE TABLE "industry_packs" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "targetIndustry" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "industry_packs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "industry_packs_code_key" ON "industry_packs"("code");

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

-- CreateIndex
CREATE UNIQUE INDEX "creative_templates_workspaceId_code_key" ON "creative_templates"("workspaceId", "code");

-- CreateIndex
CREATE INDEX "creative_templates_workspaceId_idx" ON "creative_templates"("workspaceId");

-- CreateIndex
CREATE INDEX "creative_templates_industryPackId_idx" ON "creative_templates"("industryPackId");

-- CreateIndex
CREATE INDEX "creative_templates_status_idx" ON "creative_templates"("status");

-- AddForeignKey
ALTER TABLE "creative_templates" ADD CONSTRAINT "creative_templates_industryPackId_fkey" FOREIGN KEY ("industryPackId") REFERENCES "industry_packs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "creative_templates" ADD CONSTRAINT "creative_templates_coverAssetId_fkey" FOREIGN KEY ("coverAssetId") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
