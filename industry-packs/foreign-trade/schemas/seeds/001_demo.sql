-- ORRIX OS foreign-trade 包示例种子数据（B3.1）
-- 用法：pnpm packs:seed --pack foreign-trade --workspace <workspaceId>
-- 占位符 {{workspaceId}} 由 scripts/packs/seed.mjs 替换。
-- 幂等：使用 ON CONFLICT DO NOTHING。

INSERT INTO "pack_foreign_trade"."inquiries"
  ("id", "workspaceId", "fromCountry", "countryFlag", "companyName", "summary", "priority", "channel", "receivedAt", "replied", "createdAt")
VALUES
  ('seed-inquiry-001', '{{workspaceId}}', 'US', '🇺🇸', 'Acme Trading', '[RFQ] 1000 pcs stainless steel bottle', 'high', 'email', NOW() - INTERVAL '2 hours', false, NOW() - INTERVAL '2 hours'),
  ('seed-inquiry-002', '{{workspaceId}}', 'DE', '🇩🇪', 'EuroBuy GmbH', '[Sample] request for sample kit', 'mid', 'email', NOW() - INTERVAL '1 day', false, NOW() - INTERVAL '1 day')
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "pack_foreign_trade"."quotations"
  ("id", "workspaceId", "projectId", "version", "totalAmount", "currency", "status", "createdAt")
VALUES
  ('seed-quotation-001', '{{workspaceId}}', 'seed-inquiry-001', 1, '12,800', 'USD', 'sent', NOW() - INTERVAL '1 hour')
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "pack_foreign_trade"."exchange_rates"
  ("id", "workspaceId", "pair", "value", "change24h", "updatedAt", "createdAt")
VALUES
  ('seed-fx-001', '{{workspaceId}}', 'USD/CNY', 7.1234, 0.12, NOW(), NOW())
ON CONFLICT ("workspaceId", "pair") DO NOTHING;
