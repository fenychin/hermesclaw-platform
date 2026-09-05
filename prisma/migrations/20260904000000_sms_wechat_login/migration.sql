-- 手机验证码登录 + 微信扫码登录（邀约制：仅作为已邀约账户的替代认证方式）

-- VerificationCode: 手机验证码（仅向已存在账户发送，明文不落库）
CREATE TABLE "VerificationCode" (
    "id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "targetHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "purpose" TEXT NOT NULL DEFAULT 'login',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerificationCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VerificationCode_target_purpose_createdAt_idx" ON "VerificationCode"("target", "purpose", "createdAt");
CREATE INDEX "VerificationCode_expiresAt_idx" ON "VerificationCode"("expiresAt");

-- WechatLoginState: 微信扫码登录轮询状态（mock/真实通道共用同一状态机）
CREATE TABLE "WechatLoginState" (
    "id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'login',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "unionId" TEXT,
    "openId" TEXT,
    "nickname" TEXT,
    "avatar" TEXT,
    "ip" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WechatLoginState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WechatLoginState_state_key" ON "WechatLoginState"("state");
CREATE INDEX "WechatLoginState_status_expiresAt_idx" ON "WechatLoginState"("status", "expiresAt");

-- User: 微信绑定字段
ALTER TABLE "User" ADD COLUMN "wechatUnionId" TEXT;
ALTER TABLE "User" ADD COLUMN "wechatOpenId" TEXT;

CREATE UNIQUE INDEX "User_wechatUnionId_key" ON "User"("wechatUnionId");
CREATE UNIQUE INDEX "User_wechatOpenId_key" ON "User"("wechatOpenId");
