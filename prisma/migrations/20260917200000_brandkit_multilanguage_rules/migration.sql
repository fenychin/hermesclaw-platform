-- M6 外贸终验（Prompt 8 注入②）：BrandKit.multiLanguageRules 多语言文案规则
-- 纯净增量（手写迁移，对齐 M4/M5 先例）：仅新增可选列，additive 无回填、无破坏。
-- 注意：本仓 migrate dev 会被历史迁移 checksum 漂移阻断，本迁移经 `prisma migrate deploy` 应用。

-- AlterTable
ALTER TABLE "brand_kits" ADD COLUMN "multiLanguageRules" JSONB;
