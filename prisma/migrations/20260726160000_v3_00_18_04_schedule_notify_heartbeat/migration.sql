-- ============================================================
-- v3.00.18.04-beta — 自动化数据链闭环补全
--
-- 本 migration 完成 3 项 schema 演进:
--   1. UserSchedule.notifyChannels — JSON 数组,任务结果通知渠道偏好
--   2. UserSchedule.brandKeywords — 具体品牌/关键词(修复品牌舆情模板未配置品牌名称)
--   3. ScheduleExecution.lastHeartbeatAt — 心跳时间戳,检测僵尸执行
--
-- 兼容性: 全部为新增可空字段,不破坏现有数据,可零停机部署。
-- ============================================================

-- 1. UserSchedule 新增字段
ALTER TABLE "UserSchedule"
  ADD COLUMN "notifyChannels" JSONB,
  ADD COLUMN "brandKeywords" TEXT;

-- 2. ScheduleExecution 新增心跳字段
ALTER TABLE "ScheduleExecution"
  ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);

-- 3. 心跳超时检测索引 — 用于 cron tick 查找 status=running 且 lastHeartbeatAt 过期的执行
CREATE INDEX "ScheduleExecution_status_lastHeartbeatAt_idx"
  ON "ScheduleExecution" ("status", "lastHeartbeatAt");
