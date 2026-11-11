-- 2026-10-19 DeepSeek 官方统一命名 deepseek-flash
-- 旧名 deepseek-v4-flash-vision-exp 成为端点兼容别名（端点响应 model 字段固定回 deepseek-flash）。
-- 存量行归一化：对话框/设置页以同一口径展示官方统一名；
-- 运行时兜底由 llm-provider.toDeepSeekApiModel / chat-handler.resolveClientModelId 双保险。

-- 1) DB 级默认值切换（additive only，不改动列类型/约束）
ALTER TABLE "WorkspaceSettings" ALTER COLUMN "defaultModel" SET DEFAULT 'deepseek-flash';

-- 2) 存量行归一化（仅命中两个旧名变体，用户自定义的其他值不受影响）
UPDATE "WorkspaceSettings" SET "defaultModel" = 'deepseek-flash'
WHERE "defaultModel" IN ('deepseek-v4-flash-vision-exp', 'deepseek-v4-flash');
