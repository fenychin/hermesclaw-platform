-- 2026-11-01 【企业知识中心 P4 回迁】知识域 taxonomy（层级知识本体）—— 生产 e584fbfb 于 B4 基线（0001_orrix_os_init）重写，DDL 增量不变
-- 说明：本文件仅包含本次功能变更的增量。
-- KnowledgeDomain：workspace 级层级知识域，key 被 KnowledgeAsset.businessDomain 引用，
-- keywords 驱动自动归类；status 软治理（active | deprecated），禁止物理删除（AGENTS §3.5）。

-- CreateTable
CREATE TABLE "knowledge_domains" (
    "id" TEXT NOT NULL,
    "domainId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "labelEn" TEXT,
    "labelHk" TEXT,
    "description" TEXT,
    "parentKey" TEXT,
    "keywords" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_domains_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_domains_workspaceId_key_key" ON "knowledge_domains"("workspaceId", "key");

-- CreateIndex
CREATE INDEX "knowledge_domains_workspaceId_status_idx" ON "knowledge_domains"("workspaceId", "status");
