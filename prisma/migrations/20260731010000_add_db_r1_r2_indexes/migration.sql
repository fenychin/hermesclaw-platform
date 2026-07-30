-- DB-R1 + DB-R2 修复：关键查询索引补全
-- 来源：MVP_RELEASE_REVIEW.md §5.3 数据库风险点
-- 幂等性：CREATE INDEX IF NOT EXISTS，可重复执行

-- DB-R1: Session.userId / Account.userId 独立索引
-- 用途：next-auth PrismaAdapter 按 userId 查询/删除 Session 和 Account
-- 无此索引时按 userId 查询会全表扫描，用户量 >1w 后登录/登出延迟显著

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Session_userId_idx" ON "Session"("userId");

-- DB-R2: InviteToken (status, expiresAt) 复合索引
-- 用途：cron 扫描过期 token（WHERE status='ISSUED' AND expiresAt < NOW()）
-- 原仅有单列 status 和 expiresAt 索引，数据量 >10w 时 cron 扫描效率低
-- 复合索引可同时覆盖 status 过滤 + expiresAt 范围扫描

-- CreateIndex
CREATE INDEX IF NOT EXISTS "InviteToken_status_expiresAt_idx" ON "InviteToken"("status", "expiresAt");
