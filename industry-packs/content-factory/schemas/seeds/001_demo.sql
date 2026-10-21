-- ORRIX OS content-factory 包示例种子数据（B3.2a 数据层）
-- 用法：pnpm packs:seed --pack content-factory --workspace <workspaceId>
-- 占位符 {{workspaceId}} 由 scripts/packs/seed.mjs 替换；幂等（ON CONFLICT DO NOTHING）。
-- 说明：完整 4 个 TS seed（seed-content-factory*.ts / seed-growth.ts）在 B3.2c 迁移；
--       B3.2a 先提供最小可演示数据（BrandKit → Product → Campaign）。

INSERT INTO "pack_content_factory"."brand_kits"
  ("id", "workspaceId", "name", "description", "defaultLocale", "subtitleStyle", "version", "createdAt", "updatedAt")
VALUES
  ('cf-seed-brand-001', '{{workspaceId}}', '演示品牌套件', '内容工厂演示品牌资产（B3.2a）', 'zh-CN', '{}'::jsonb, 1, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "pack_content_factory"."products"
  ("id", "workspaceId", "brandKitId", "name", "category", "sellingPoints", "targetUsers", "useCases", "version", "createdAt", "updatedAt")
VALUES
  ('cf-seed-product-001', '{{workspaceId}}', 'cf-seed-brand-001', '演示产品 A', 'demo', '["高质量","可定制"]'::jsonb, '["中小企业"]'::jsonb, '["内容营销"]'::jsonb, 1, NOW(), NOW()),
  ('cf-seed-product-002', '{{workspaceId}}', 'cf-seed-brand-001', '演示产品 B', 'demo', '["性价比","交付快"]'::jsonb, '["贸易商"]'::jsonb, '["短视频投放"]'::jsonb, 1, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "pack_content_factory"."campaigns"
  ("id", "workspaceId", "brandKitId", "industryPackId", "name", "businessGoal", "productIds", "channels", "status", "version", "createdAt", "updatedAt")
VALUES
  ('cf-seed-campaign-001', '{{workspaceId}}', 'cf-seed-brand-001', 'content-factory', '演示内容战役', '品牌曝光与线索获取', '["cf-seed-product-001","cf-seed-product-002"]'::jsonb, '["video","social"]'::jsonb, 'DRAFT', 1, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
