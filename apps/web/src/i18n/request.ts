import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";

export const LOCALES = ["zh-CN", "en-US", "zh-TW"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/**
 * next-intl 请求配置（无 middleware，cookie 驱动）
 * —— 从 lang cookie 读取用户语言，未设置或非法时回退到默认 zh-CN
 * —— messages 按 locale 动态导入，避免把所有语言打包进初始 bundle
 */
export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const raw = cookieStore.get("lang")?.value;
  const locale = raw && isLocale(raw) ? raw : DEFAULT_LOCALE;

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
