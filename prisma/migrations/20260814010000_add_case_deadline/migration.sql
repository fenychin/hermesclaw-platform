-- N4 收口：OrrixCase 加 deadlineAt（等待截止时间）+ (status, deadlineAt) 复合索引
-- 审查：仅 ALTER orrix_cases ADD COLUMN + CREATE INDEX，不触及其他旧表

-- AlterTable
ALTER TABLE "orrix_cases" ADD COLUMN "deadlineAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "orrix_cases_status_deadlineAt_idx" ON "orrix_cases"("status", "deadlineAt");
