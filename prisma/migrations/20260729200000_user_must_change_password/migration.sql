-- User: 添加 mustChangePassword 字段
-- 邀约审批通过后用统一初始密码创建账号；首次登录后必须改密码才能继续使用
-- true → 登录后强制跳转 /settings/security 改密码；改密码成功后置 false
ALTER TABLE "User"
    ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
