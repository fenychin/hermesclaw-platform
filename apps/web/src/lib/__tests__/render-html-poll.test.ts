/**
 * render-html 客户端轮询 helper 回归测试（2026-09-01「Failed to fetch」根因修复）
 *
 * 锁定 start → poll 循环的关键行为：
 * - 缓存命中一步 done；running → 轮询至 done
 * - failed 透出服务端错误；not_found 自动重新 POST 一次（进程重启自愈）
 * - 总等待超时给出可行动文案；外部中止（组件卸载）即停
 * 全部注入 fake fetcher + 立即 sleep，纯同步可控。
 */
import { describe, it, expect } from "vitest"
import { startAndPollRenderHtml } from "@/lib/research/render-html-poll"

const VALID = { topic: "t", kpiMetrics: [], sections: [], warnings: [] }

interface Call {
  url: string
  method: string
}

/** 按脚本顺序消费响应的 fetcher stub（单次命中即消费，防重复匹配死循环）；记录全部调用 */
function scriptFetcher(responses: Array<{ match: (c: Call) => boolean; body: unknown }>) {
  const calls: Call[] = []
  const remaining = [...responses]
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? "GET" }
    calls.push(call)
    const idx = remaining.findIndex((r) => r.match(call))
    if (idx === -1) throw new Error(`unexpected fetch: ${call.method} ${call.url}`)
    const [hit] = remaining.splice(idx, 1)
    return {
      ok: true,
      status: 200,
      json: async () => hit.body,
    }
  }) as unknown as typeof fetch
  return { fetcher, calls }
}

const noSleep = () => Promise.resolve()
const baseDeps = { sleep: noSleep, intervalMs: 1 }

describe("startAndPollRenderHtml", () => {
  it("缓存命中：POST 直接 done，零轮询", async () => {
    const { fetcher, calls } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "done", data: VALID } },
      },
    ])
    const result = await startAndPollRenderHtml(
      { synthesis: "s", topic: "t", sourceUrls: [] },
      { ...baseDeps, fetcher },
    )
    expect(result).toEqual(VALID)
    expect(calls).toHaveLength(1)
  })

  it("running → 轮询至 done", async () => {
    const { fetcher, calls } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "a".repeat(64) } },
      },
      {
        match: (c) => c.method === "GET",
        body: { success: true, data: { status: "running" } },
      },
      {
        match: (c) => c.method === "GET",
        body: { success: true, data: { status: "done", data: VALID } },
      },
    ])
    const result = await startAndPollRenderHtml(
      { synthesis: "s", topic: "t", sourceUrls: [] },
      { ...baseDeps, fetcher },
    )
    expect(result).toEqual(VALID)
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2)
    expect(calls[1]?.url).toContain(`key=${"a".repeat(64)}`)
  })

  it("failed：reject 并透出服务端错误信息", async () => {
    const { fetcher } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "b".repeat(64) } },
      },
      {
        match: (c) => c.method === "GET",
        body: { success: true, data: { status: "failed", error: "AI 助手调用失败：Z.AI 请求超时" } },
      },
    ])
    await expect(
      startAndPollRenderHtml({ synthesis: "s", topic: "t", sourceUrls: [] }, { ...baseDeps, fetcher }),
    ).rejects.toThrow("Z.AI 请求超时")
  })

  it("not_found：自动重新 POST 一次（进程重启自愈）", async () => {
    const { fetcher, calls } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "c".repeat(64) } },
      },
      {
        match: (c) => c.method === "GET",
        body: { success: true, data: { status: "not_found" } },
      },
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "done", data: VALID } },
      },
    ])
    const result = await startAndPollRenderHtml(
      { synthesis: "s", topic: "t", sourceUrls: [] },
      { ...baseDeps, fetcher },
    )
    expect(result).toEqual(VALID)
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2)
  })

  it("not_found 两次：拒绝并提示任务丢失", async () => {
    const { fetcher } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "d".repeat(64) } },
      },
      { match: (c) => c.method === "GET", body: { success: true, data: { status: "not_found" } } },
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "d".repeat(64) } },
      },
      { match: (c) => c.method === "GET", body: { success: true, data: { status: "not_found" } } },
    ])
    await expect(
      startAndPollRenderHtml({ synthesis: "s", topic: "t", sourceUrls: [] }, { ...baseDeps, fetcher }),
    ).rejects.toThrow("任务丢失")
  })

  it("总等待超时：给出可行动文案（不再出现英文 Failed to fetch）", async () => {
    const { fetcher } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "e".repeat(64) } },
      },
      { match: (c) => c.method === "GET", body: { success: true, data: { status: "running" } } },
      { match: () => true, body: { success: true, data: { status: "running" } } },
    ])
    // 真实 sleep 2ms，让 deadline 自然耗尽
    const slowSleep = () => new Promise<void>((r) => setTimeout(r, 2))
    await expect(
      startAndPollRenderHtml(
        { synthesis: "s", topic: "t", sourceUrls: [] },
        { fetcher, sleep: slowSleep, intervalMs: 1, maxWaitMs: 5 },
      ),
    ).rejects.toThrow("生成超时")
  })

  it("外部中止（组件卸载）：立即停止并提示已取消", async () => {
    const controller = new AbortController()
    const { fetcher } = scriptFetcher([
      {
        match: (c) => c.method === "POST",
        body: { success: true, data: { status: "running", cacheKey: "f".repeat(64) } },
      },
      { match: (c) => c.method === "GET", body: { success: true, data: { status: "running" } } },
    ])
    const abortingSleep = () => {
      controller.abort()
      return Promise.resolve()
    }
    await expect(
      startAndPollRenderHtml(
        { synthesis: "s", topic: "t", sourceUrls: [] },
        { fetcher, sleep: abortingSleep, intervalMs: 1, signal: controller.signal },
      ),
    ).rejects.toThrow("已取消")
  })

  it("POST 返回 success=false：透出服务端 error", async () => {
    const { fetcher } = scriptFetcher([
      { match: () => true, body: { success: false, error: "参数校验失败: synthesis 为空" } },
    ])
    await expect(
      startAndPollRenderHtml({ synthesis: "s", topic: "t", sourceUrls: [] }, { ...baseDeps, fetcher }),
    ).rejects.toThrow("参数校验失败")
  })

  it("done 载荷缺 sections（形状异常）：抛可读错误而非裸 TypeError（'map' 崩溃防御）", async () => {
    const { fetcher } = scriptFetcher([
      { match: () => true, body: { success: true, data: { status: "done", data: { topic: "t" } } } },
    ])
    await expect(
      startAndPollRenderHtml({ synthesis: "s", topic: "t", sourceUrls: [] }, { ...baseDeps, fetcher }),
    ).rejects.toThrow("结构异常")
  })
})
