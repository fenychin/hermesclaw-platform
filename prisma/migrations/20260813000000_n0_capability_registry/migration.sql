-- N0 ORRIX Capability Registry（纯增量：仅新增 5 张表及其索引，不触及任何既有表）
-- 来源：docs/contracts/orrix-capability-contract-v1.md §8
-- 生成方式：prisma migrate diff --from-schema <旧> --to-schema <新> --script
--   （本机 PostgreSQL 不可达（P1010），故用文件到文件 diff 生成，与 migrate dev 增量路径等价）

-- CreateTable
CREATE TABLE "orrix_capability_contracts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "capabilityId" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_implementations" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "implementationId" TEXT NOT NULL,
    "capabilityId" TEXT NOT NULL,
    "contractVersionRange" TEXT NOT NULL,
    "implementationVersion" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_implementations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_policy_bindings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "implementationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orrix_capability_policy_bindings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_runtime_status" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "implementationId" TEXT NOT NULL,
    "availability" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orrix_capability_runtime_status_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orrix_capability_audit_events" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "eventType" TEXT NOT NULL,
    "capabilityId" TEXT,
    "implementationId" TEXT,
    "actorId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orrix_capability_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_contracts_workspaceId_capabilityId_contrac_key" ON "orrix_capability_contracts"("workspaceId", "capabilityId", "contractVersion");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_implementations_workspaceId_implementation_key" ON "orrix_capability_implementations"("workspaceId", "implementationId", "implementationVersion");

-- CreateIndex
CREATE UNIQUE INDEX "orrix_capability_policy_bindings_workspaceId_implementation_key" ON "orrix_capability_policy_bindings"("workspaceId", "implementationId", "policySnapshotVersion");

-- CreateIndex
CREATE INDEX "orrix_capability_runtime_status_workspaceId_implementationI_idx" ON "orrix_capability_runtime_status"("workspaceId", "implementationId", "observedAt");

-- CreateIndex
CREATE INDEX "orrix_capability_audit_events_workspaceId_eventType_created_idx" ON "orrix_capability_audit_events"("workspaceId", "eventType", "createdAt");
