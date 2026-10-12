import { describe, it, expect } from "vitest"
import { withDeprecationHeaders, withDeprecation } from "../capability-deprecation"

describe("capability-deprecation 旧路由弃用头", () => {
  it("withDeprecationHeaders 设置 Deprecation 与 Link 头", () => {
    const res = withDeprecationHeaders(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    expect(res.headers.get("Deprecation")).toBe("true")
    expect(res.headers.get("Link")).toBe('</api/v2/capabilities>; rel="successor-version"')
    // body 与状态码保持不变（只追加头，不改业务逻辑）
    expect(res.status).toBe(200)
  })

  it("withDeprecation 高阶包装对每个响应追加头", async () => {
    const handler = withDeprecation(async () => new Response(JSON.stringify({ data: 1 }), { status: 200 }))
    const res = await handler()
    expect(res.headers.get("Deprecation")).toBe("true")
    expect(res.headers.get("Link")).toBe('</api/v2/capabilities>; rel="successor-version"')
  })

  it("withDeprecation 包装错误响应也追加头", async () => {
    const handler = withDeprecation(async () => new Response("not found", { status: 404 }))
    const res = await handler()
    expect(res.headers.get("Deprecation")).toBe("true")
    expect(res.status).toBe(404)
  })
})
