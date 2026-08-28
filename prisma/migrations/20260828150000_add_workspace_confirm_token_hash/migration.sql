-- AlterTable: Workspace 确认短语哈希（P2 自助配置改造，替代部署 env 方案）
-- 仅存 sha256 哈希，不回显明文；OWNER 通过设置页 POST 自助配置
ALTER TABLE "Workspace" ADD COLUMN "automationL3ConfirmTokenHash" TEXT,
ADD COLUMN "automationL4ConfirmTokenHash" TEXT;
