-- CreateTable: 模型用量明细（设置 → 用量管理页真实数据源）
-- token 数来自 provider 返回的 usage；credits 按 token 计费表换算
CREATE TABLE "ModelUsageRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "product" TEXT NOT NULL DEFAULT 'Chat',
    "source" TEXT,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "totalTokens" INTEGER NOT NULL,
    "creditsUsed" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelUsageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModelUsageRecord_workspaceId_createdAt_idx" ON "ModelUsageRecord"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_userId_createdAt_idx" ON "ModelUsageRecord"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelUsageRecord_model_createdAt_idx" ON "ModelUsageRecord"("model", "createdAt");
