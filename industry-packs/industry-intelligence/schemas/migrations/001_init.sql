-- ORRIX OS industry-intelligence 包建表 DDL（B3.3）
-- 由 prisma migrate diff --from-empty --to-schema prisma/packs/industry-intelligence.prisma 生成
-- 安装器按 schemaDeclarations / 本文件执行；可重复执行（IF NOT EXISTS）。
-- 归属 PostgreSQL schema: pack_industry_intelligence；禁止外键指向底座 public 表。

CREATE SCHEMA IF NOT EXISTS "pack_industry_intelligence";

-- CreateSchema

-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_industry_intelligence"."market_intelligence" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "credibility" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
    "impactLevel" TEXT NOT NULL DEFAULT 'mid',
    "suggestedAction" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "market_intelligence_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX IF NOT EXISTS "market_intelligence_workspaceId_idx" ON "pack_industry_intelligence"."market_intelligence"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "market_intelligence_workspaceId_publishedAt_idx" ON "pack_industry_intelligence"."market_intelligence"("workspaceId", "publishedAt");

