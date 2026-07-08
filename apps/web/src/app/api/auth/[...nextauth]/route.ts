import { handlers } from "@/lib/auth";

/**
 * Auth.js v5  catch-all route handler。
 *
 * Next.js App Router 的动态 catch-all 路由可直接导出 handlers，
 * 由 Auth.js 内部解析 `params.nextauth`，无需手动 unwrap context。
 */
export const { GET, POST } = handlers;
