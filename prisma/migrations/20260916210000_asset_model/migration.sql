-- Asset model (Prompt 1 / M1: brand & product context layer)
-- Data rule: assets without a declared license (licenseStatus = undecided /
-- rejected) must never be used by production tasks. The gate lives in the
-- service layer (assertAssetUsable); the column just persists the state.
-- FK RESTRICT on brandKitId/productId follows the same convention as products.
-- ASCII-only comments by design (Prisma 7 SQL parser multi-byte misalignment).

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

-- CreateIndex
CREATE INDEX "assets_workspaceId_idx" ON "assets"("workspaceId");

-- CreateIndex
CREATE INDEX "assets_brandKitId_idx" ON "assets"("brandKitId");

-- CreateIndex
CREATE INDEX "assets_productId_idx" ON "assets"("productId");

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "brand_kits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
