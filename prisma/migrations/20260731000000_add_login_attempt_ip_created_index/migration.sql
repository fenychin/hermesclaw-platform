-- Stage 1 P0 安全修复：LoginAttempt [ip, createdAt] 复合索引
-- 来源：L-03 账户锁定策略修复
-- 用途：5 次失败锁定需按 IP + 时间窗口查询失败次数，无此索引会全表扫描
-- 幂等性：CREATE INDEX IF NOT EXISTS，可重复执行

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LoginAttempt_ip_createdAt_idx" ON "LoginAttempt"("ip", "createdAt");
