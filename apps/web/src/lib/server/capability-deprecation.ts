/**
 * 旧路由弃用响应头注入（N1-3 / G2 裁决 COEXIST_READONLY）
 *
 * 契约 §11：旧 /api/capabilities/* 保留只读代理 ≥ 90 天，响应头加 Deprecation，
 * 之后下线。本 helper 只追加响应头，不改任何业务逻辑。
 */
export function withDeprecationHeaders(res: Response): Response {
  res.headers.set("Deprecation", "true")
  res.headers.set("Link", '</api/v2/capabilities>; rel="successor-version"')
  return res
}

/**
 * 高阶包装：对旧路由 handler 的每个响应（含 RBAC 拒绝）追加弃用头。
 * 旧路由只需把 `export const X = withRBAC(...)` 改为
 * `export const X = withDeprecation(withRBAC(...))`，diff 最小、不改业务逻辑。
 */
export function withDeprecation<Args extends unknown[]>(
  handler: (...args: Args) => Response | Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => withDeprecationHeaders(await handler(...args))
}
