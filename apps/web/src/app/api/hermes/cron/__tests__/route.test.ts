/**
 * /api/hermes/cron 内存实现测试（M11.2 #12）
 *
 * 不依赖外部 DB；用 globalThis Map 验证 GET/POST/DELETE 路径。
 */
import { describe, it, expect, beforeEach } from "vitest"

describe("/api/hermes/cron 内存 CRUD（M11.2 #12）", () => {
  beforeEach(() => {
    // 清空 store
    // @ts-ignore
    globalThis.__hermesCronStore = undefined
  })

  it("GET 无 workspaceId 返回 400", async () => {
    const { GET } = await import("../route")
    const res = await GET(new Request("http://localhost/api/hermes/cron"))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.success).toBe(false)
  })

  it("POST 缺少必填字段返回 400", async () => {
    const { POST } = await import("../route")
    const res = await POST(
      new Request("http://localhost/api/hermes/cron", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: "ws_default" }),
      }),
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.issues).toBeDefined()
  })

  it("POST 非法 cron 表达式被拒绝", async () => {
    const { POST } = await import("../route")
    const res = await POST(
      new Request("http://localhost/api/hermes/cron", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId: "ws_default",
          name: "test",
          cronExpression: "not-a-cron",
          payload: {},
        }),
      }),
    )
    expect(res.status).toBe(400)
  })

  it("POST 合法 -> GET 列出 -> DELETE 删除", async () => {
    const { POST, GET, DELETE } = await import("../route")

    const create = await POST(
      new Request("http://localhost/api/hermes/cron", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId: "ws_default",
          name: "test cron",
          cronExpression: "0 0 * * *",
          payload: { kind: "noop" },
        }),
      }),
    )
    expect(create.status).toBe(201)
    const created = await create.json()
    expect(created.success).toBe(true)
    expect(created.data.id).toMatch(/^cron_/)
    expect(created.data.enabled).toBe(true)

    const list = await GET(new Request("http://localhost/api/hermes/cron?workspaceId=ws_default"))
    expect(list.status).toBe(200)
    const body = await list.json()
    expect(body.data.tasks).toHaveLength(1)
    expect(body.data.tasks[0].id).toBe(created.data.id)

    const del = await DELETE(
      new Request(`http://localhost/api/hermes/cron?workspaceId=ws_default&id=${created.data.id}`),
    )
    expect(del.status).toBe(200)
    const after = await GET(new Request("http://localhost/api/hermes/cron?workspaceId=ws_default"))
    const afterBody = await after.json()
    expect(afterBody.data.tasks).toHaveLength(0)
  })

  it("DELETE 不存在的 id 返回 404", async () => {
    const { DELETE } = await import("../route")
    const res = await DELETE(
      new Request("http://localhost/api/hermes/cron?workspaceId=ws_default&id=cron_missing"),
    )
    expect(res.status).toBe(404)
  })
})