-- 我的产物 / 个人资产库（2026-11-03）
-- 对话框 chat 生成的 HTML 交付物（PPT 演示文稿 / 报告）自动沉淀为工作空间资产。
-- Additive-only：仅新增表，不动既有表。
CREATE TABLE "deliverable_artifacts" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT,
    "messageId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'document',
    "format" TEXT NOT NULL DEFAULT 'html',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sourcePrompt" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deliverable_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "deliverable_artifacts_workspaceId_kind_createdAt_idx" ON "deliverable_artifacts"("workspaceId", "kind", "createdAt");
CREATE INDEX "deliverable_artifacts_workspaceId_createdAt_idx" ON "deliverable_artifacts"("workspaceId", "createdAt");
CREATE INDEX "deliverable_artifacts_conversationId_idx" ON "deliverable_artifacts"("conversationId");
