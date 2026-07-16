-- PR-4A: Artifact 运行时持久化模型
-- ArtifactRecord / ArtifactAccessGrant / ArtifactIntegrityCheck
-- 这些模型与现有 Artifact（文件附件解析）分离，专注于可追溯、可验证、可受控下载的治理产物。

-- CreateTable: ArtifactRecord
CREATE TABLE "ArtifactRecord" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "connectorId" TEXT,
    "receiptId" TEXT NOT NULL,
    "receiptHash" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageRef" TEXT NOT NULL,
    "previewKind" TEXT NOT NULL DEFAULT 'none',
    "retentionUntil" TIMESTAMP(3),
    "sensitivity" TEXT NOT NULL DEFAULT 'internal',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "failureReasonCode" TEXT,
    "failureMessage" TEXT,
    "automationLevel" TEXT NOT NULL DEFAULT 'L2',
    "riskLevel" TEXT NOT NULL DEFAULT 'low',
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArtifactRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ArtifactAccessGrant
CREATE TABLE "ArtifactAccessGrant" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactAccessGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ArtifactIntegrityCheck
CREATE TABLE "ArtifactIntegrityCheck" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "expectedSha256" TEXT NOT NULL,
    "actualSha256" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkReason" TEXT NOT NULL DEFAULT 'initial',
    "auditTraceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactIntegrityCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactRecord_artifactId_key" ON "ArtifactRecord"("artifactId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_workspaceId_createdAt_idx" ON "ArtifactRecord"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ArtifactRecord_taskId_idx" ON "ArtifactRecord"("taskId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_workflowRunId_idx" ON "ArtifactRecord"("workflowRunId");

-- CreateIndex
CREATE INDEX "ArtifactRecord_status_idx" ON "ArtifactRecord"("status");

-- CreateIndex
CREATE INDEX "ArtifactRecord_receiptHash_idx" ON "ArtifactRecord"("receiptHash");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactRecord_taskId_workflowRunId_idempotencyKey_key" ON "ArtifactRecord"("taskId", "workflowRunId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactAccessGrant_grantId_key" ON "ArtifactAccessGrant"("grantId");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_workspaceId_artifactId_idx" ON "ArtifactAccessGrant"("workspaceId", "artifactId");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_actor_status_idx" ON "ArtifactAccessGrant"("actor", "status");

-- CreateIndex
CREATE INDEX "ArtifactAccessGrant_expiresAt_idx" ON "ArtifactAccessGrant"("expiresAt");

-- CreateIndex
CREATE INDEX "ArtifactIntegrityCheck_workspaceId_artifactId_idx" ON "ArtifactIntegrityCheck"("workspaceId", "artifactId");

-- CreateIndex
CREATE INDEX "ArtifactIntegrityCheck_verified_idx" ON "ArtifactIntegrityCheck"("verified");
