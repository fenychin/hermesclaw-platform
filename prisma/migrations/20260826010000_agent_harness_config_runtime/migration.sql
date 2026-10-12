-- AlterTable: Phase2 harnessConfig 运行时载体（additive，可空）
-- AddColumn
ALTER TABLE "Agent" ADD COLUMN "harnessConfigJson" TEXT;
