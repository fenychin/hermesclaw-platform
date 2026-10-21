import { defineRouting } from "next-intl/routing";

/**
 * i18n 路由配置（无 URL 前缀，locale 由 cookie 驱动）
 * —— localePrefix: "never" 表示路径不带语言段（/settings/preferences 而非 /zh-CN/...）
 * —— 与 preferences 页写下的 lang cookie 配合，由 i18n/request.ts 读取决定实际语言
 */
export const routing = defineRouting({
  locales: ["zh-CN", "en-US", "zh-HK"],
  defaultLocale: "zh-CN",
  localePrefix: "never",
});
