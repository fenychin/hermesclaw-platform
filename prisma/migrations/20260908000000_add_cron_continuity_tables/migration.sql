-- CreateTable
CREATE TABLE "CronContinuitySnapshot" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'scheduled',
    "cronExpression" TEXT,
    "nextRunAt" TIMESTAMP(3),
    "checkpointId" TEXT,
    "contextPayload" JSONB NOT NULL DEFAULT '{}',
    "lastReceiptId" TEXT,
    "continuityNotes" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CronContinuitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CronHandoffRecord" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "fromInstanceId" TEXT NOT NULL,
    "toInstanceId" TEXT NOT NULL,
    "handoffAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CronHandoffRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CronContinuitySnapshot_snapshotId_key" ON "CronContinuitySnapshot"("snapshotId");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_workspaceId_state_idx" ON "CronContinuitySnapshot"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_scheduleId_capturedAt_idx" ON "CronContinuitySnapshot"("scheduleId", "capturedAt");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_taskId_idx" ON "CronContinuitySnapshot"("taskId");

-- CreateIndex
CREATE INDEX "CronContinuitySnapshot_lastReceiptId_idx" ON "CronContinuitySnapshot"("lastReceiptId");

-- CreateIndex
CREATE INDEX "CronHandoffRecord_snapshotId_idx" ON "CronHandoffRecord"("snapshotId");

-- CreateIndex
CREATE INDEX "CronHandoffRecord_toInstanceId_handoffAt_idx" ON "CronHandoffRecord"("toInstanceId", "handoffAt");

-- AddForeignKey
ALTER TABLE "CronContinuitySnapshot" ADD CONSTRAINT "CronContinuitySnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
