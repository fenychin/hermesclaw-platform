-- CreateTable DeliveryPlan（Phase 2 阶段 2：交付计划和审批门禁）
CREATE TABLE "DeliveryPlan" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parentPlanId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "payload" JSONB NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "approvalCheckpointId" TEXT,
    "policySnapshotVersion" TEXT NOT NULL,
    "auditTraceId" TEXT,
    "createdBy" TEXT NOT NULL,
    "revisedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryPlan_planId_key" ON "DeliveryPlan"("planId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_workspaceId_status_idx" ON "DeliveryPlan"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "DeliveryPlan_taskId_idx" ON "DeliveryPlan"("taskId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_workflowRunId_idx" ON "DeliveryPlan"("workflowRunId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_parentPlanId_idx" ON "DeliveryPlan"("parentPlanId");

-- CreateIndex
CREATE INDEX "DeliveryPlan_auditTraceId_idx" ON "DeliveryPlan"("auditTraceId");
