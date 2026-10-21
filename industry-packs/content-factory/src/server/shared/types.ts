/**
 * Pack server shared types（从 apps/web/src/types 抽出的最小面）
 * 包内不得 import 底座代码，故复制必要类型定义。
 */
export type AuditRiskLevel = "low" | "medium" | "high"
export type AuditTriggeredBy = "user" | "agent" | "cron" | "system"
