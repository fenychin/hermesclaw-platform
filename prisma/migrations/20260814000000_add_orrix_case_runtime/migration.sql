-- N4 Case 运行时（长周期 Case / Epoch / Checkpoint / Signal）
-- 仅新增 4 表，不改动任何既有表（N4-2 审查证据：CREATE TABLE + 索引，无 ALTER）

-- CreateTable
CREATE TABLE "orrix_cases" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "idempotencyKey" TEXT NOT NULL,
    "currentEpoch" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orrix_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_epochs" (
    "id" TEXT NOT NULL,
    "epochId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "epochNo" INTEGER NOT NULL,
    "planId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "summaryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_case_epochs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_checkpoints" (
    "id" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "epochNo" INTEGER NOT NULL,
    "frozenVersions" JSONB NOT NULL,
    "contextSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_case_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_case_signals" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "orrix_case_signals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orrix_cases_caseId_key" ON "orrix_cases"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_cases_idempotencyKey_key" ON "orrix_cases"("idempotencyKey");

-- CreateIndex
CREATE INDEX "orrix_cases_workspaceId_status_idx" ON "orrix_cases"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_epochs_epochId_key" ON "orrix_case_epochs"("epochId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_epochs_caseId_epochNo_key" ON "orrix_case_epochs"("caseId", "epochNo");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_checkpoints_checkpointId_key" ON "orrix_case_checkpoints"("checkpointId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_checkpoints_caseId_epochNo_key" ON "orrix_case_checkpoints"("caseId", "epochNo");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_signals_signalId_key" ON "orrix_case_signals"("signalId");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_case_signals_idempotencyKey_key" ON "orrix_case_signals"("idempotencyKey");

-- CreateIndex
CREATE INDEX "orrix_case_signals_caseId_type_idx" ON "orrix_case_signals"("caseId", "type");
