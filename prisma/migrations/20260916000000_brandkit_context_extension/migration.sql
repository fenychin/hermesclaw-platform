-- 内容工厂（Prompt 1 / M1，2026-09-16）：
-- BrandKit 扩展品牌上下文字段：描述/目标市场/语调/主辅色/Logo/
-- 禁用词/敏感主张/合规说明/默认语言 + version 乐观计数 + archivedAt 软删除。
-- 全部可空或带默认值：存量行零回填、零破坏；additive only。
ALTER TABLE "brand_kits" ADD COLUMN "description" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "targetMarkets" JSONB;
ALTER TABLE "brand_kits" ADD COLUMN "toneOfVoice" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "primaryColor" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "secondaryColor" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "logoUrl" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "disallowedTerms" JSONB;
ALTER TABLE "brand_kits" ADD COLUMN "sensitiveClaims" JSONB;
ALTER TABLE "brand_kits" ADD COLUMN "complianceNotes" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "defaultLocale" TEXT;
ALTER TABLE "brand_kits" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "brand_kits" ADD COLUMN "archivedAt" TIMESTAMP(3);
