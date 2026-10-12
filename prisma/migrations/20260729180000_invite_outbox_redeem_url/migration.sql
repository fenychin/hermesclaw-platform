-- 邀约邮件 outbox：添加 redeemUrlEncrypted 字段
-- 修复 bug：email consumer 原用 tokenId 构建 redeemUrl，导致 redeem API 找不到 token
-- 现在在创建 outbox 时加密存储 redeemUrl（含 rawToken），email consumer 解密后使用
ALTER TABLE "InviteEmailOutbox"
    ADD COLUMN "redeemUrlEncrypted" TEXT;
