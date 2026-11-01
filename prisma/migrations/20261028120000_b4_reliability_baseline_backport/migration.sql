-- B4 可靠性底座回迁（orrix-os 9bbf9d4d0 0001_orrix_os_init → 生产线）
-- additive only：仅新增表/枚举/索引/可空列，不修改任何既有列（§13.5 部署前置）
-- DDL 与 orrix-os 基线逐字对齐，字段与 apps/web/src/lib/server 消费方一致：
--   - idempotency_keys        ← pack-install-idempotency.ts（B5 安装幂等）
--   - operation_outbox        ← reliability/outbox-service.ts（B8 事件外送）
--   - dead_letter_jobs        ← reliability/outbox-service.ts（死信处置）
--   - pack_signing_keys       ← pack-signing-service.ts（B5 密钥轮换信任源）
--   - IndustryPackInstallation 三列 ← industry-pack-loader.ts 签名留痕写入

-- CreateEnum
CREATE TYPE "PackKeyStatus" AS ENUM ('active', 'retired', 'compromised');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'sent', 'failed', 'dead');

-- CreateTable
CREATE TABLE "pack_signing_keys" (
    "id" TEXT NOT NULL,
    "keyName" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL DEFAULT 'ed25519',
    "publicKey" TEXT NOT NULL,
    "status" "PackKeyStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pack_signing_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operation_outbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "operation_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "responseRef" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dead_letter_jobs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "error" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "dead_letter_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pack_signing_keys_keyName_key" ON "pack_signing_keys"("keyName");

-- CreateIndex
CREATE INDEX "operation_outbox_status_nextRetryAt_idx" ON "operation_outbox"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "operation_outbox_workspaceId_aggregateType_aggregateId_idx" ON "operation_outbox"("workspaceId", "aggregateType", "aggregateId");

-- CreateIndex
CREATE INDEX "idempotency_keys_expiresAt_idx" ON "idempotency_keys"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_workspaceId_scope_key_key" ON "idempotency_keys"("workspaceId", "scope", "key");

-- CreateIndex
CREATE INDEX "dead_letter_jobs_status_createdAt_idx" ON "dead_letter_jobs"("status", "createdAt");

-- AddColumn（可空列，无默认值回填，O(1) 元数据变更）
ALTER TABLE "IndustryPackInstallation" ADD COLUMN "signedManifestHash" TEXT;
ALTER TABLE "IndustryPackInstallation" ADD COLUMN "signature" TEXT;
ALTER TABLE "IndustryPackInstallation" ADD COLUMN "signingKeyId" TEXT;
