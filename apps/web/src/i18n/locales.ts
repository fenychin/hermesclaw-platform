/**
 * 语言枚举与归一化（客户端安全，零依赖）
 * —— 独立成模块：i18n/request.ts 依赖 next-intl/server + next/headers，
 *    客户端组件（偏好设置页）不能 import，故纯函数放此处共用。
 */
export const LOCALES = ["zh-CN", "en-US", "zh-HK"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/**
 * 旧版繁体 locale 兼容：历史上「繁体中文」选项的值为 zh-TW（台湾腔），
 * 现已改为港式 zh-HK。旧 lang cookie / 旧数据库偏好值统一归一化到 zh-HK，
 * 避免存量用户静默回落到 zh-CN。
 */
export function normalizeLocale(value: string | undefined | null): Locale {
  const raw = value === "zh-TW" ? "zh-HK" : value;
  return raw && isLocale(raw) ? raw : DEFAULT_LOCALE;
}
