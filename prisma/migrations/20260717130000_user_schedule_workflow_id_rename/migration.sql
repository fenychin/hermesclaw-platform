-- 字段重命名：UserSchedule.targetWorkflowTemplateId → UserSchedule.workflowId
-- （语义更清晰，避免与 Industry Pack 的 templateId 混淆）

ALTER TABLE "UserSchedule" ADD COLUMN IF NOT EXISTS "workflowId" TEXT;

UPDATE "UserSchedule"
SET "workflowId" = "targetWorkflowTemplateId"
WHERE "workflowId" IS NULL AND "targetWorkflowTemplateId" IS NOT NULL;

-- 不删除 targetWorkflowTemplateId，向后兼容老代码读取