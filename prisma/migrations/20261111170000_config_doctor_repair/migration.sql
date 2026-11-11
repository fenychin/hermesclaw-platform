-- 2026-11-11 配置医生 PR-3：受控修复（沙盒 / 修复 / 修复操作）
-- Additive-only：仅新建三张表，不改动任何既有表结构。
-- 不建 Workspace 外键（日志型表，与 AuditLog 同口径）；
-- RepairOp → Repair 保留级联删除（同一次修复的操作明细）。

CREATE TABLE IF NOT EXISTS "config_doctor_sandboxes" (
    "sandboxId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "findingIds" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "config_doctor_sandboxes_pkey" PRIMARY KEY ("sandboxId")
);

CREATE INDEX IF NOT EXISTS "config_doctor_sandboxes_workspaceId_userId_status_idx"
    ON "config_doctor_sandboxes"("workspaceId", "userId", "status");
CREATE INDEX IF NOT EXISTS "config_doctor_sandboxes_status_expiresAt_idx"
    ON "config_doctor_sandboxes"("status", "expiresAt");

CREATE TABLE IF NOT EXISTS "config_doctor_repairs" (
    "repairId" TEXT NOT NULL,
    "sandboxId" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "opType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "executionMode" TEXT NOT NULL,
    "planFingerprint" TEXT NOT NULL,
    "verifyUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "config_doctor_repairs_pkey" PRIMARY KEY ("repairId")
);

CREATE INDEX IF NOT EXISTS "config_doctor_repairs_workspaceId_status_idx"
    ON "config_doctor_repairs"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "config_doctor_repairs_status_verifyUntil_idx"
    ON "config_doctor_repairs"("status", "verifyUntil");

CREATE TABLE IF NOT EXISTS "config_doctor_repair_ops" (
    "opId" TEXT NOT NULL,
    "repairId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "opType" TEXT NOT NULL,
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "beforeSnapshot" JSONB NOT NULL,
    "afterSnapshot" JSONB NOT NULL,
    "compensationStrategy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "errorCode" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    CONSTRAINT "config_doctor_repair_ops_pkey" PRIMARY KEY ("opId")
);

CREATE UNIQUE INDEX IF NOT EXISTS "config_doctor_repair_ops_idempotencyKey_key"
    ON "config_doctor_repair_ops"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "config_doctor_repair_ops_repairId_seq_idx"
    ON "config_doctor_repair_ops"("repairId", "seq");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'config_doctor_repair_ops_repairId_fkey'
    ) THEN
        ALTER TABLE "config_doctor_repair_ops"
            ADD CONSTRAINT "config_doctor_repair_ops_repairId_fkey"
            FOREIGN KEY ("repairId") REFERENCES "config_doctor_repairs"("repairId")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
