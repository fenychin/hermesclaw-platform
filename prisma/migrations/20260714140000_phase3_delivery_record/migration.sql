-- CreateTable DeliveryRecord + AcceptanceCriterion（Phase 2 阶段 3：可验证交付证据与完成裁定）
CREATE TABLE "DeliveryRecord" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "taskId" TEXT,
    "planId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parentRecordId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'partial',
    "summary" JSONB NOT NULL,
    "receiptIntegrity" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT,
    "traceId" TEXT,
    "evaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evaluatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryRecord_recordId_key" ON "DeliveryRecord"("recordId");
CREATE INDEX "DeliveryRecord_workspaceId_status_idx" ON "DeliveryRecord"("workspaceId", "status");
CREATE INDEX "DeliveryRecord_workflowRunId_idx" ON "DeliveryRecord"("workflowRunId");
CREATE INDEX "DeliveryRecord_taskId_idx" ON "DeliveryRecord"("taskId");
CREATE INDEX "DeliveryRecord_planId_idx" ON "DeliveryRecord"("planId");
CREATE INDEX "DeliveryRecord_traceId_idx" ON "DeliveryRecord"("traceId");

CREATE TABLE "AcceptanceCriterion" (
    "id" TEXT NOT NULL,
    "criterionId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "verificationMethod" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "evidenceRefs" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "failureReason" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcceptanceCriterion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AcceptanceCriterion_criterionId_key" ON "AcceptanceCriterion"("criterionId");
CREATE INDEX "AcceptanceCriterion_recordId_idx" ON "AcceptanceCriterion"("recordId");
CREATE INDEX "AcceptanceCriterion_workspaceId_status_idx" ON "AcceptanceCriterion"("workspaceId", "status");
