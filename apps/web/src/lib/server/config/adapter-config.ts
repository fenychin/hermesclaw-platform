/**
 * 适配器全局配置
 *
 * 版本号锁定策略：Hermes / OpenClaw 版本升级须经 HEP 审批流程，
 * 禁止在未经审批的情况下修改 version 字段。
 */

/**
 * 解析 Mock 开关。
 *
 * P0-002: 不再以 "development fallback" 模糊生产行为。
 * - 生产环境：永远 false（额外由 env.ts fail-fast 兜底）
 * - 非生产环境：仅当显式设置为 'true' 时启用，未设置时默认 false（真实 adapter）
 */
function resolveUseMock(explicitFlag: string | undefined): boolean {
  if (process.env.NODE_ENV === 'production') return false
  if (explicitFlag === 'true') return true
  return false
}

export const ADAPTER_CONFIG = {
  hermes: {
    /** 锁定版本，升级须经 HEP 审批（2026-09-03 HEP 已批准 '0.3.2' → '0.21.0'） */
    version: '0.21.0',
    /** Hermes API 基础地址 */
    baseUrl: process.env.HERMES_API_URL ?? 'http://localhost:8000',
    /** 请求超时时间（毫秒） */
    timeout: 30000,
    /** 是否启用 Mock 模式（仅非生产环境显式 HERMES_USE_MOCK=true 时启用；生产强制禁用） */
    useMock: resolveUseMock(process.env.HERMES_USE_MOCK),
  },
  openclaw: {
    /** 锁定版本，升级须经 HEP 审批 */
    version: '0.2.1',
    /** OpenClaw API 基础地址 */
    baseUrl: process.env.OPENCLAW_API_URL ?? 'http://localhost:8001',
    /** 请求超时时间（毫秒） */
    timeout: 15000,
    /** 是否启用 Mock 模式（仅非生产环境显式 OPENCLAW_USE_MOCK=true 时启用；生产强制禁用） */
    useMock: resolveUseMock(process.env.OPENCLAW_USE_MOCK),
  },
} as const

export type AdapterConfig = typeof ADAPTER_CONFIG
