-- 2026-11-11 配置医生（Config Doctor）PR-1：只读诊断运行记录
-- Additive-only：仅新建两张表，不改动任何既有表结构。
-- 说明：不建 Workspace 外键（日志型表，与 AuditLog 同口径），避免对底座表产生级联约束；
--       ConfigDoctorFinding → ConfigDoctorRun 保留级联删除（同一运行的分析产物）。

CREATE TABLE IF NOT EXISTS "config_doctor_runs" (
    "runId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "triggerSource" TEXT NOT NULL DEFAULT 'chat',
    "status" TEXT NOT NULL DEFAULT 'completed',
    "probeTotal" INTEGER NOT NULL DEFAULT 0,
    "probeSucceeded" INTEGER NOT NULL DEFAULT 0,
    "findingCount" INTEGER NOT NULL DEFAULT 0,
    "degradedCount" INTEGER NOT NULL DEFAULT 0,
    "reportJson" JSONB,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "config_doctor_runs_pkey" PRIMARY KEY ("runId")
);

CREATE INDEX IF NOT EXISTS "config_doctor_runs_workspaceId_createdAt_idx"
    ON "config_doctor_runs"("workspaceId", "createdAt");

CREATE TABLE IF NOT EXISTS "config_doctor_findings" (
    "findingId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "faultCode" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "targetKind" TEXT,
    "targetId" TEXT,
    "contextKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "config_doctor_findings_pkey" PRIMARY KEY ("findingId")
);

CREATE INDEX IF NOT EXISTS "config_doctor_findings_workspaceId_faultCode_createdAt_idx"
    ON "config_doctor_findings"("workspaceId", "faultCode", "createdAt");

CREATE INDEX IF NOT EXISTS "config_doctor_findings_runId_idx"
    ON "config_doctor_findings"("runId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'config_doctor_findings_runId_fkey'
    ) THEN
        ALTER TABLE "config_doctor_findings"
            ADD CONSTRAINT "config_doctor_findings_runId_fkey"
            FOREIGN KEY ("runId") REFERENCES "config_doctor_runs"("runId")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
