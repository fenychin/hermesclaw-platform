-- 标准编队主/子层级（2026-10-17 套餐对齐）：子 Agent 指向所属主 Agent
-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "parentAgentId" TEXT;

-- CreateIndex
CREATE INDEX "Agent_parentAgentId_idx" ON "Agent"("parentAgentId");

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_parentAgentId_fkey" FOREIGN KEY ("parentAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
