/**
 * 应用层默认运营行业包 — 运行时配置（Phase 6 P6-3 / B3.5）
 *
 * 语义：resolveScenarioRef(ref, DEFAULT_PACK_ID) 中 ref 不含 packId 前缀时的兜底。
 * 底座不再硬编码任何行业包；部署方通过 DEFAULT_INDUSTRY_PACK_ID 指定运营包，
 * 未配置时使用通用占位 default（scenario ref 解析会落在通用模板/空结果）。
 */

export const DEFAULT_PACK_ID = process.env.DEFAULT_INDUSTRY_PACK_ID || "default"
