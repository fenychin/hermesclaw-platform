import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";
import { normalizeLocale } from "./locales";

/**
 * next-intl 请求配置（无 middleware，cookie 驱动）
 * —— 从 lang cookie 读取用户语言，未设置或非法时回退到默认 zh-CN
 * —— messages 按 locale 动态导入，避免把所有语言打包进初始 bundle
 */
export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const locale = normalizeLocale(cookieStore.get("lang")?.value);

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
