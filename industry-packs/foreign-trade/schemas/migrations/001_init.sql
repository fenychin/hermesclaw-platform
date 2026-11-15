-- ORRIX OS foreign-trade 包建表 DDL（B3.1）
-- 由 prisma migrate diff --from-empty --to-schema prisma/packs/foreign-trade.prisma 生成
-- 安装器按 schemaDeclarations / 本文件执行；可重复执行（IF NOT EXISTS）。
-- 归属 PostgreSQL schema: pack_foreign_trade；禁止外键指向底座 public 表。

CREATE SCHEMA IF NOT EXISTS "pack_foreign_trade";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "pack_foreign_trade";
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_foreign_trade"."inquiries" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fromCountry" TEXT NOT NULL,
    "countryFlag" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'mid',
    "channel" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "replied" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_foreign_trade"."quotations" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "totalAmount" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE IF NOT EXISTS "pack_foreign_trade"."exchange_rates" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "pair" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "change24h" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX IF NOT EXISTS "inquiries_workspaceId_idx" ON "pack_foreign_trade"."inquiries"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "inquiries_workspaceId_createdAt_idx" ON "pack_foreign_trade"."inquiries"("workspaceId", "createdAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "inquiries_workspaceId_priority_idx" ON "pack_foreign_trade"."inquiries"("workspaceId", "priority");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "inquiries_workspaceId_replied_receivedAt_idx" ON "pack_foreign_trade"."inquiries"("workspaceId", "replied", "receivedAt");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "quotations_workspaceId_idx" ON "pack_foreign_trade"."quotations"("workspaceId");
-- CreateIndex
CREATE INDEX IF NOT EXISTS "exchange_rates_workspaceId_idx" ON "pack_foreign_trade"."exchange_rates"("workspaceId");
-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "exchange_rates_workspaceId_pair_key" ON "pack_foreign_trade"."exchange_rates"("workspaceId", "pair");
