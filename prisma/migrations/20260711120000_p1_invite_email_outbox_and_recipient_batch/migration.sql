-- ============================================================
-- Stage 1 P1 不可变 migration — InviteEmailOutbox + InviteRecipientBatch
-- 三域归属：Hermes Control Kernel + Industry Pack + OpenClaw Runtime
--
-- 范围：
--   1. InviteEmailOutbox 表（邮件投递 outbox，状态机 6 态）
--   2. InviteRecipientBatch 表（高风险 Campaign 加密存储收件人）
--   3. Workspace/InviteCampaign/InviteToken 反向关系列已自动建立
--
-- 设计原则：
--   - 不可变：创建后不再修改；任何后续调整走追加 migration
--   - 幂等键：InviteEmailOutbox.idempotencyKey @unique（数据库级防重复）
--   - 加密存储：PII 整改——原始 email 仅以 AES-GCM blob 持久化
--     + recipientFingerprint 用于审计与跨实体追溯
--   - 状态机：CANCELLED 新增（Campaign 关闭/过期时联动）
--
-- 提供方：apps/web/src/lib/server/invite/
--   - email-outbox-claim.ts：FOR UPDATE SKIP LOCKED 抢占
--   - email-consumer.ts：邮件投递（OpenClaw dispatchTask 标准路径）
--   - recipient-crypto.ts：AES-GCM 加解密工具
--
-- 测试覆盖：apps/web/src/lib/server/__tests__/p1-email-outbox-*.test.ts（CI 集成测试）
-- ============================================================

-- ============================================================
-- 1. InviteEmailOutbox 表
-- ============================================================
CREATE TABLE "InviteEmailOutbox" (
    "outboxId"              TEXT NOT NULL,
    "workspaceId"           TEXT NOT NULL,
    "campaignId"            TEXT NOT NULL,
    "tokenId"               TEXT NOT NULL,
    "recipientFingerprint"  TEXT NOT NULL,
    "recipientEncrypted"    TEXT NOT NULL,
    "taskId"                TEXT NOT NULL,
    "workflowRunId"         TEXT,
    "status"                TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount"          INTEGER NOT NULL DEFAULT 0,
    "claimedAt"             TIMESTAMP(3),
    "claimedBy"             TEXT,
    "dispatchedAt"          TIMESTAMP(3),
    "completedAt"           TIMESTAMP(3),
    "nextRetryAt"           TIMESTAMP(3),
    "failureReason"         TEXT,
    "emailSendId"           TEXT,
    "receiptId"             TEXT,
    "idempotencyKey"        TEXT NOT NULL,
    "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"             TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InviteEmailOutbox_pkey" PRIMARY KEY ("outboxId")
);

-- 幂等键唯一约束（数据库级防重复投递）
CREATE UNIQUE INDEX "InviteEmailOutbox_idempotencyKey_key" ON "InviteEmailOutbox"("idempotencyKey");

-- 普通索引
CREATE INDEX "InviteEmailOutbox_workspaceId_idx" ON "InviteEmailOutbox"("workspaceId");
CREATE INDEX "InviteEmailOutbox_status_nextRetryAt_idx" ON "InviteEmailOutbox"("status", "nextRetryAt");
CREATE INDEX "InviteEmailOutbox_campaignId_idx" ON "InviteEmailOutbox"("campaignId");
CREATE INDEX "InviteEmailOutbox_tokenId_idx" ON "InviteEmailOutbox"("tokenId");
CREATE INDEX "InviteEmailOutbox_taskId_idx" ON "InviteEmailOutbox"("taskId");
CREATE INDEX "InviteEmailOutbox_emailSendId_idx" ON "InviteEmailOutbox"("emailSendId");
CREATE INDEX "InviteEmailOutbox_receiptId_idx" ON "InviteEmailOutbox"("receiptId");
CREATE INDEX "InviteEmailOutbox_recipientFingerprint_idx" ON "InviteEmailOutbox"("recipientFingerprint");

-- 外键约束（含 CASCADE 级联清理）
ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteEmailOutbox" ADD CONSTRAINT "InviteEmailOutbox_tokenId_fkey"
  FOREIGN KEY ("tokenId") REFERENCES "InviteToken"("tokenId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================
-- 2. InviteRecipientBatch 表（PII 加密存储）
-- ============================================================
CREATE TABLE "InviteRecipientBatch" (
    "batchId"               TEXT NOT NULL,
    "workspaceId"           TEXT NOT NULL,
    "campaignId"            TEXT NOT NULL,
    "batchEncrypted"        TEXT NOT NULL,
    "fingerprintSet"        TEXT NOT NULL DEFAULT '[]',
    "count"                 INTEGER NOT NULL DEFAULT 0,
    "approvalCheckpointId"  TEXT,
    "createdBy"             TEXT NOT NULL,
    "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt"            TIMESTAMP(3),
    CONSTRAINT "InviteRecipientBatch_pkey" PRIMARY KEY ("batchId")
);

-- 同一 workspace+campaign+approvalCheckpoint 唯一（防止重复创建）
CREATE UNIQUE INDEX "InviteRecipientBatch_workspaceId_campaignId_approvalCheckp_key"
  ON "InviteRecipientBatch"("workspaceId", "campaignId", "approvalCheckpointId");

CREATE INDEX "InviteRecipientBatch_workspaceId_idx" ON "InviteRecipientBatch"("workspaceId");
CREATE INDEX "InviteRecipientBatch_campaignId_idx" ON "InviteRecipientBatch"("campaignId");
CREATE INDEX "InviteRecipientBatch_approvalCheckpointId_idx" ON "InviteRecipientBatch"("approvalCheckpointId");
CREATE INDEX "InviteRecipientBatch_consumedAt_idx" ON "InviteRecipientBatch"("consumedAt");

-- 外键约束
ALTER TABLE "InviteRecipientBatch" ADD CONSTRAINT "InviteRecipientBatch_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InviteRecipientBatch" ADD CONSTRAINT "InviteRecipientBatch_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "InviteCampaign"("campaignId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================
-- 3. Workspace/InviteCampaign 反向关系列自动建立（Prisma 在生成 migration
--    时已自动包含 inviteCampaigns / recipientBatches 等反向数组；这些是
--    应用层字段，不需要 DDL 变更）。
-- ============================================================

-- ============================================================
-- 状态机约定（注释形式，PostgreSQL 不支持原生 enum 字符串约束）：
--   InviteEmailOutbox.status: 'PENDING' | 'DISPATCHING' | 'DISPATCHED'
--                              | 'COMPLETED' | 'FAILED' | 'CANCELLED'
--   InviteEmailOutbox 状态迁移（应用层 enforce）：
--     PENDING -> DISPATCHING -> DISPATCHED -> COMPLETED
--                              \-> FAILED
--     PENDING / DISPATCHING -> CANCELLED（Campaign 关闭/过期时）
--     DISPATCHED / COMPLETED 不可取消
-- ============================================================