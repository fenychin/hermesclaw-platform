-- 邀约注册制：内测申请名单表
-- 数据闭环：CTA 申请 → 管理员审批 → 自动签发邀约
CREATE TABLE "WaitlistEntry" (
    "id"                  TEXT NOT NULL,
    "email"               TEXT NOT NULL,
    "emailFingerprint"    TEXT NOT NULL,
    "company"             TEXT,
    "useCase"             TEXT,
    "status"              TEXT NOT NULL DEFAULT 'PENDING',
    "source"              TEXT NOT NULL DEFAULT 'CTA',
    "appliedAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt"          TIMESTAMP(3),
    "reviewerId"          TEXT,
    "rejectReason"        TEXT,
    "approvedCampaignId"  TEXT,

    CONSTRAINT "WaitlistEntry_pkey" PRIMARY KEY ("id")
);

-- 唯一索引：同邮箱不可重复申请
CREATE UNIQUE INDEX "WaitlistEntry_email_key" ON "WaitlistEntry"("email");

-- 状态索引：管理员按 PENDING 过滤
CREATE INDEX "WaitlistEntry_status_idx" ON "WaitlistEntry"("status");

-- 审批时间索引：按审批时间排序
CREATE INDEX "WaitlistEntry_reviewedAt_idx" ON "WaitlistEntry"("reviewedAt");

-- 外键：审批通过的申请关联到 InviteCampaign
ALTER TABLE "WaitlistEntry"
    ADD CONSTRAINT "WaitlistEntry_approvedCampaignId_fkey"
    FOREIGN KEY ("approvedCampaignId") REFERENCES "InviteCampaign"("campaignId")
    ON DELETE SET NULL ON UPDATE CASCADE;
