-- 内容工厂（Prompt 0，2026-09-15）：
-- AuditLog 增加 inputHash：关键输入 sha256 摘要（同输入重放追溯/幂等审计）。
-- nullable：存量记录与无输入摘要的轻量动作保持 null。
-- additive only：不影响现有索引与查询路径。
ALTER TABLE "AuditLog" ADD COLUMN "inputHash" TEXT;
