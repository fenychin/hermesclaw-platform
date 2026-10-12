CREATE TABLE "knowledge_assets" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "businessDomain" TEXT NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "retentionPolicyId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "activeVersionId" TEXT,
    "owner" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "indexSnapshotId" TEXT,
    "auditTraceId" TEXT NOT NULL,
    "isOfficial" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_asset_versions" (
    "id" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "contentDigest" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT,
    "content" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "principals" JSONB NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "scanProfile" TEXT NOT NULL,
    "riskFlags" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_asset_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_derivatives" (
    "id" TEXT NOT NULL,
    "derivativeId" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "aclVersion" TEXT NOT NULL,
    "principals" JSONB NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "sourceDigest" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_derivatives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_index_snapshots" (
    "id" TEXT NOT NULL,
    "indexSnapshotId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "assetVersionIds" JSONB NOT NULL,
    "embeddingModelVersion" TEXT NOT NULL,
    "chunkingPolicyVersion" TEXT NOT NULL,
    "rankingPolicyVersion" TEXT NOT NULL,
    "evaluationReportId" TEXT,
    "approvalId" TEXT,
    "builtAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_index_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_queries" (
    "id" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "retrievalMode" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "policySnapshotId" TEXT NOT NULL,
    "indexSnapshotId" TEXT,
    "answerStatus" TEXT NOT NULL,
    "auditTraceId" TEXT NOT NULL,
    "retrievalConfidence" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_queries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_evidence" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "assetVersionId" TEXT NOT NULL,
    "derivativeId" TEXT NOT NULL,
    "locator" JSONB NOT NULL,
    "sourceDigest" TEXT NOT NULL,
    "aclDecisionId" TEXT NOT NULL,
    "relevanceScore" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_assets_assetId_key" ON "knowledge_assets"("assetId");

-- CreateIndex
CREATE INDEX "knowledge_assets_tenantId_status_idx" ON "knowledge_assets"("tenantId", "status");

-- CreateIndex
CREATE INDEX "knowledge_assets_tenantId_createdAt_idx" ON "knowledge_assets"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_asset_versions_assetVersionId_key" ON "knowledge_asset_versions"("assetVersionId");

-- CreateIndex
CREATE INDEX "knowledge_asset_versions_assetId_idx" ON "knowledge_asset_versions"("assetId");

-- CreateIndex
CREATE INDEX "knowledge_asset_versions_tenantId_idx" ON "knowledge_asset_versions"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_derivatives_derivativeId_key" ON "knowledge_derivatives"("derivativeId");

-- CreateIndex
CREATE INDEX "knowledge_derivatives_assetVersionId_idx" ON "knowledge_derivatives"("assetVersionId");

-- CreateIndex
CREATE INDEX "knowledge_derivatives_tenantId_idx" ON "knowledge_derivatives"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_index_snapshots_indexSnapshotId_key" ON "knowledge_index_snapshots"("indexSnapshotId");

-- CreateIndex
CREATE INDEX "knowledge_index_snapshots_tenantId_status_idx" ON "knowledge_index_snapshots"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_queries_queryId_key" ON "knowledge_queries"("queryId");

-- CreateIndex
CREATE INDEX "knowledge_queries_tenantId_createdAt_idx" ON "knowledge_queries"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_evidence_evidenceId_key" ON "knowledge_evidence"("evidenceId");

-- CreateIndex
CREATE INDEX "knowledge_evidence_queryId_idx" ON "knowledge_evidence"("queryId");
