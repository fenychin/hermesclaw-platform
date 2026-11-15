-- 2026-11-15：能力版本唯一键改为工作空间维度。
--
-- 背景：官方办公应用（飞书/企微/Slack MCP）按工作空间安装，但旧唯一索引
-- (capabilityId, version) 是全局的 —— 工作空间 A 已注册 mcp:orrix-feishu@1.0.0
-- 后，工作空间 B 注册同能力会被 registerCapability 判为「已注册」而跳过写入，
-- 导致 B 的插件市场刷新后显示未安装、对话框「+ 插件」菜单也查不到（数据链断裂）。
--
-- 迁移为 (workspaceId, capabilityId, version) 唯一：同一能力可在不同工作空间
-- 各自维护安装/弃用状态。

DROP INDEX IF EXISTS "CapabilityVersion_capabilityId_version_key";

CREATE UNIQUE INDEX "CapabilityVersion_workspaceId_capabilityId_version_key"
  ON "CapabilityVersion" ("workspaceId", "capabilityId", "version");
