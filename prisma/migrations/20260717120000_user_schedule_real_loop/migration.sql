-- 用户级定时任务真实闭环
-- 1. 正式创建此前仅存在于 schema 的 UserSchedule / ScheduleExecution
-- 2. 记录唯一调度 owner、IANA 时区、Industry Pack 模板版本与输入
-- 3. 通过 scheduledFor 唯一约束保证同一计划窗口只执行一次

CREATE TABLE IF NOT EXISTS "UserSchedule" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cronExpression" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "targetWorkflowTemplateId" TEXT,
    "templateId" TEXT,
    "packId" TEXT,
    "packVersion" TEXT,
    "inputContext" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "schedulerOwner" TEXT NOT NULL DEFAULT 'local',
    "openclawJobId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserSchedule_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "UserSchedule"
    ADD COLUMN IF NOT EXISTS "description" TEXT,
    ADD COLUMN IF NOT EXISTS "timezone" TEXT NOT NULL DEFAULT 'UTC',
    ADD COLUMN IF NOT EXISTS "templateId" TEXT,
    ADD COLUMN IF NOT EXISTS "workflowId" TEXT,
    ADD COLUMN IF NOT EXISTS "packId" TEXT,
    ADD COLUMN IF NOT EXISTS "packVersion" TEXT,
    ADD COLUMN IF NOT EXISTS "inputContext" JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS "schedulerOwner" TEXT NOT NULL DEFAULT 'local',
    ADD COLUMN IF NOT EXISTS "openclawJobId" TEXT,
    ADD COLUMN IF NOT EXISTS "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "lastError" TEXT;

-- 历史数据迁移：将 targetWorkflowTemplateId 复制到新 workflowId
UPDATE "UserSchedule"
SET "workflowId" = "targetWorkflowTemplateId"
WHERE "workflowId" IS NULL AND "targetWorkflowTemplateId" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "ScheduleExecution" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "triggerType" TEXT NOT NULL DEFAULT 'cron',
    "workflowRunId" TEXT,
    "errorMessage" TEXT,
    "output" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleExecution_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ScheduleExecution"
    ADD COLUMN IF NOT EXISTS "scheduledFor" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "attempt" INTEGER NOT NULL DEFAULT 1;

UPDATE "ScheduleExecution"
SET "scheduledFor" = COALESCE("triggeredAt", "createdAt", CURRENT_TIMESTAMP)
WHERE "scheduledFor" IS NULL;

ALTER TABLE "ScheduleExecution"
    ALTER COLUMN "scheduledFor" SET NOT NULL,
    ALTER COLUMN "output" TYPE JSONB
      USING CASE WHEN "output" IS NULL THEN NULL ELSE to_jsonb("output") END;

UPDATE "ScheduleExecution" SET "status" = 'completed' WHERE "status" = 'success';
UPDATE "ScheduleExecution" SET "triggerType" = 'manual' WHERE "triggerType" = 'template';

CREATE UNIQUE INDEX IF NOT EXISTS "UserSchedule_openclawJobId_key" ON "UserSchedule"("openclawJobId");
CREATE INDEX IF NOT EXISTS "UserSchedule_workspaceId_idx" ON "UserSchedule"("workspaceId");
CREATE INDEX IF NOT EXISTS "UserSchedule_workspaceId_enabled_idx" ON "UserSchedule"("workspaceId", "enabled");
CREATE INDEX IF NOT EXISTS "UserSchedule_schedulerOwner_enabled_nextRunAt_idx" ON "UserSchedule"("schedulerOwner", "enabled", "nextRunAt");

CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleExecution_scheduleId_scheduledFor_attempt_key"
    ON "ScheduleExecution"("scheduleId", "scheduledFor", "attempt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_workspaceId_triggeredAt_idx" ON "ScheduleExecution"("workspaceId", "triggeredAt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_scheduleId_triggeredAt_idx" ON "ScheduleExecution"("scheduleId", "triggeredAt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_status_triggeredAt_idx" ON "ScheduleExecution"("status", "triggeredAt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_workflowRunId_idx" ON "ScheduleExecution"("workflowRunId");

DO $$ BEGIN
    ALTER TABLE "UserSchedule" ADD CONSTRAINT "UserSchedule_workspaceId_fkey"
        FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE "ScheduleExecution" ADD CONSTRAINT "ScheduleExecution_scheduleId_fkey"
        FOREIGN KEY ("scheduleId") REFERENCES "UserSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;
