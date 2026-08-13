-- ============================================================
-- 邀约指定用户测试 — Stage 1 P0 migration
-- 三域归属：Hermes Control Kernel
--
-- 说明：
--   1. 仓库 Prisma 7.8.0 migrate diff 在 from-migrations + to-schema 模式下
--      输出为空（schema provider 与 migrations 历史混用 SQLite/PG 风格导致
--      diff 工具无法生成有效 SQL）。本文件按 schema.prisma 手工生成，
--      等同 `prisma migrate dev --create-only` 的预期输出。
--   2. Provider: PostgreSQL（与 prisma/schema.prisma datasource 一致）。
--   3. 所有字段按 schema 注释语义生成；DEFAULT 与 NOT NULL 与 schema 一致。
--   4. 索引命名遵循 Prisma 7 默认约定：表名_字段名_idx / 复合索引_字段名_idx
-- ============================================================

-- 1. WorkspaceKind enum
CREATE TYPE "WorkspaceKind" AS ENUM ('STANDARD', 'TESTER');

-- 2. Workspace.kind 字段扩展 + 索引
ALTER TABLE "Workspace"
  ADD COLUMN "kind" "WorkspaceKind" NOT NULL DEFAULT 'STANDARD';

CREATE INDEX "Workspace_kind_idx" ON "Workspace"("kind");

-- 3. BudgetPolicy
CREATE TABLE "BudgetPolicy" (
    "policyId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "dailyTaskQuota" INTEGER NOT NULL DEFAULT 0,
    "dailyRealLlmCallQuota" INTEGER NOT NULL DEFAULT 0,
    "connectorCallQuota" INTEGER NOT NULL DEFAULT 0,
    "llmNodeWhitelist" TEXT NOT NULL DEFAULT '[]',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetPolicy_pkey" PRIMARY KEY ("policyId")
);

CREATE UNIQUE INDEX "BudgetPolicy_policyId_key" ON "BudgetPolicy"("policyId");
CREATE INDEX "BudgetPolicy_workspaceId_idx" ON "BudgetPolicy"("workspaceId");
CREATE INDEX "BudgetPolicy_workspaceId_isDefault_idx" ON "BudgetPolicy"("workspaceId", "isDefault");

-- 4. InviteCampaign
CREATE TABLE "InviteCampaign" (
    "campaignId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "targetScenarioIds" TEXT NOT NULL,
    "budgetPolicyId" TEXT NOT NULL,
    "workspaceTemplateId" TEXT,
    "emailRecipients" TEXT NOT NULL DEFAULT '[]',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedReason" TEXT,

    CONSTRAINT "InviteCampaign_pkey" PRIMARY KEY ("campaignId")
);

CREATE INDEX "InviteCampaign_workspaceId_idx" ON "InviteCampaign"("workspaceId");
CREATE INDEX "InviteCampaign_workspaceId_status_idx" ON "InviteCampaign"("workspaceId", "status");
CREATE INDEX "InviteCampaign_budgetPolicyId_idx" ON "InviteCampaign"("budgetPolicyId");
CREATE INDEX "InviteCampaign_expiresAt_idx" ON "InviteCampaign"("expiresAt");

-- 5. InviteToken
CREATE TABLE "InviteToken" (
    "tokenId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailFingerprint" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "singleUse" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ISSUED',
    "redeemedAt" TIMESTAMP(3),
    "redeemedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "expiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InviteToken_pkey" PRIMARY KEY ("tokenId")
);

CREATE UNIQUE INDEX "InviteToken_tokenHash_key" ON "InviteToken"("tokenHash");
CREATE INDEX "InviteToken_campaignId_idx" ON "InviteToken"("campaignId");
CREATE INDEX "InviteToken_email_idx" ON "InviteToken"("email");
CREATE INDEX "InviteToken_status_idx" ON "InviteToken"("status");
CREATE INDEX "InviteToken_expiresAt_idx" ON "InviteToken"("expiresAt");

-- 6. TesterWorkspaceBinding
CREATE TABLE "TesterWorkspaceBinding" (
    "bindingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "boundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,

    CONSTRAINT "TesterWorkspaceBinding_pkey" PRIMARY KEY ("bindingId")
);

CREATE UNIQUE INDEX "TesterWorkspaceBinding_userId_campaignId_key" ON "TesterWorkspaceBinding"("userId", "campaignId");
CREATE INDEX "TesterWorkspaceBinding_workspaceId_idx" ON "TesterWorkspaceBinding"("workspaceId");
CREATE INDEX "TesterWorkspaceBinding_campaignId_idx" ON "TesterWorkspaceBinding"("campaignId");
CREATE INDEX "TesterWorkspaceBinding_tokenId_idx" ON "TesterWorkspaceBinding"("tokenId");

-- 7. InviteOnboardingOutbox
CREATE TABLE "InviteOnboardingOutbox" (
    "outboxId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InviteOnboardingOutbox_pkey" PRIMARY KEY ("outboxId")
);

CREATE INDEX "InviteOnboardingOutbox_workspaceId_idx" ON "InviteOnboardingOutbox"("workspaceId");
CREATE INDEX "InviteOnboardingOutbox_status_nextRetryAt_idx" ON "InviteOnboardingOutbox"("status", "nextRetryAt");
CREATE INDEX "InviteOnboardingOutbox_campaignId_idx" ON "InviteOnboardingOutbox"("campaignId");
CREATE INDEX "InviteOnboardingOutbox_tokenId_idx" ON "InviteOnboardingOutbox"("tokenId");
CREATE INDEX "InviteOnboardingOutbox_taskId_idx" ON "InviteOnboardingOutbox"("taskId");

-- 8. 外键约束
ALTER TABLE "BudgetPolicy"
  ADD CONSTRAINT "BudgetPolicy_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteCampaign"
  ADD CONSTRAINT "InviteCampaign_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteCampaign"
  ADD CONSTRAINT "InviteCampaign_budgetPolicyId_fkey"
  FOREIGN KEY ("budgetPolicyId") REFERENCES "BudgetPolicy"("policyId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InviteToken"
  ADD CONSTRAINT "InviteToken_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TesterWorkspaceBinding"
  ADD CONSTRAINT "TesterWorkspaceBinding_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TesterWorkspaceBinding"
  ADD CONSTRAINT "TesterWorkspaceBinding_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TesterWorkspaceBinding"
  ADD CONSTRAINT "TesterWorkspaceBinding_tokenId_fkey"
  FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InviteOnboardingOutbox"
  ADD CONSTRAINT "InviteOnboardingOutbox_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteOnboardingOutbox"
  ADD CONSTRAINT "InviteOnboardingOutbox_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteOnboardingOutbox"
  ADD CONSTRAINT "InviteOnboardingOutbox_tokenId_fkey"
  FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE CASCADE ON UPDATE CASCADE;