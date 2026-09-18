-- Product card model (Prompt 1 / M1: brand & product context layer)
-- Data rule: a Product must belong to a BrandKit.
-- brandKitId is NOT NULL with FK RESTRICT, so a Product cannot outlive its BrandKit.
-- No workspaceId FK on purpose: the parent brand_kits baseline table has none, and
-- seed data may target the implicit 'default' workspace. ASCII-only comments by
-- design (Prisma 7 SQL parser misaligns byte offsets on multi-byte characters).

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

-- CreateIndex
CREATE INDEX "products_workspaceId_idx" ON "products"("workspaceId");

-- CreateIndex
CREATE INDEX "products_brandKitId_idx" ON "products"("brandKitId");

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_brandKitId_fkey" FOREIGN KEY ("brandKitId") REFERENCES "brand_kits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
