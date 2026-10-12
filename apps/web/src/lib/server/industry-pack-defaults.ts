/**
 * 应用层默认运营行业包 — 运行时配置（Phase 6 P6-3）
 *
 * 背景：P5 底座剥离后 SDK 已移除隐式默认值，应用层曾在 6 处调用点
 * 重复硬编码 `const DEFAULT_PACK_ID = "foreign-trade"`。收敛为单一运行时配置源：
 *   - 环境变量 DEFAULT_INDUSTRY_PACK_ID（切换运营行业时零代码改动）
 *   - 缺省 fallback "foreign-trade"（当前唯一实际运营的行业包）
 *
 * 语义：resolveScenarioRef(ref, DEFAULT_PACK_ID) 中 ref 不含 packId 前缀时的兜底。
 */

export const DEFAULT_PACK_ID = process.env.DEFAULT_INDUSTRY_PACK_ID || "foreign-trade"
