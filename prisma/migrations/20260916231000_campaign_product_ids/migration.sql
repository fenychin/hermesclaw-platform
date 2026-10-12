-- Campaign.productIds: JSON string[] of related Product ids
-- Service layer validates existence and archived state (no FK for JSON arrays)
ALTER TABLE "campaigns" ADD COLUMN "productIds" JSONB NOT NULL DEFAULT '[]';
