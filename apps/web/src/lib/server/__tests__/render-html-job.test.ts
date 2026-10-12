/**
 * render-html 异步渲染 Job 回归测试（2026-09-01「Failed to fetch / Z.AI 超时」根因修复）
 *
 * 复现的生产缺陷（同步长请求架构）：
 * 1. POST /api/search/research/render-html 同步挂起 150~300s 等 LLM 生成 →
 *    中间代理（宝塔反代 / Nginx proxy_read_timeout）掐断连接 → 浏览器 "Failed to fetch"
 * 2. Z.AI 偶发超 150s → abort 直接抛出、无第二次机会（stage:"html" 排除推理模型，
 *    生产仅配 Z.AI 时零回退候选）→ 整体硬失败
 * 3. 用户点「重试」对同一输入并发再发起一次完整 LLM 调用（双倍烧钱）
 *
 * 本测试锁定异步 Job + 轮询架构下的关键行为：
 * - 启动立即返回 running（不等待 LLM），同 key 重复启动去重（只调一次 LLM）
 * - 缓存命中零 LLM 调用
 * - 瞬时故障（超时）自动重试一次
 * - 持续失败 → poll 返回 failed 且透出原始错误
 * - 跨 workspace 轮询隔离
 */
import { createHash } from "node:crypto"
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    researchRenderCache: {
      findFirst: vi.fn(),
      update: vi.fn(async () => ({})),
      upsert: vi.fn(async () => ({})),
    },
  },
}))
vi.mock("@/lib/server/llm-provider", () => ({
  callLlmJson: vi.fn(),
  isProviderAvailable: vi.fn(() => true),
  resolveModelRouteStrict: vi.fn(() => ({ provider: "deepseek", model: "deepseek-v4-flash" })),
}))

import { prisma } from "@/lib/prisma"
import { callLlmJson } from "@/lib/server/llm-provider"
import {
  startRenderHtmlJob,
  pollRenderHtmlJob,
  renderHtmlCacheKey,
  _resetRenderHtmlJobsForTest,
} from "@/lib/server/research/render-html-job"

const findFirst = vi.mocked(prisma.researchRenderCache.findFirst)
const upsert = vi.mocked(prisma.researchRenderCache.upsert)
const callLlmJsonMock = vi.mocked(callLlmJson)

const VALID_RESPONSE = {
  topic: "储能行业研究",
  kpiMetrics: [],
  sections: [
    { id: "s1", title: "行业格局", summary: "格局摘要", bullets: ["要点一"] },
  ],
  warnings: [],
  version: "1.2.0",
  generatedAt: "2026-09-01T00:00:00.000Z",
}

/** 有状态 DB mock：upsert 写入内存，findFirst 按 workspaceId 过滤读出（与真实 Prisma 查询一致） */
function stubDbCache(workspaceId = "ws-1") {
  let stored: { id: string; body: unknown } | null = null
  findFirst.mockImplementation(async (args) =>
    args?.where?.workspaceId === workspaceId ? stored : null,
  )
  upsert.mockImplementation(async (args) => {
    stored = { id: "row1", body: args.create.body }
    return stored as never
  })
  return () => stored
}

const PARAMS = {
  workspaceId: "ws-1",
  synthesis: "# 研究报告\n\n正文内容",
  topic: "储能行业研究",
  sourceUrls: ["https://example.com/a"],
}

beforeEach(() => {
  _resetRenderHtmlJobsForTest()
  vi.clearAllMocks()
})

describe("startRenderHtmlJob / pollRenderHtmlJob", () => {
  it("启动立即返回 running（不等待 LLM）；同 key 重复启动去重，只调一次 LLM；完成后 poll 返回 done", async () => {
    stubDbCache()
    let resolveLlm!: (v: string) => void
    callLlmJsonMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveLlm = resolve
        }),
    )

    const started = await startRenderHtmlJob(PARAMS)
    expect(started.status).toBe("running")
    if (started.status !== "running") return
    expect(started.cacheKey).toMatch(/^[a-f0-9]{64}$/)

    // LLM 未完成时重复启动：去重，不发起第二次 LLM 调用
    const second = await startRenderHtmlJob(PARAMS)
    expect(second).toEqual({ status: "running", cacheKey: started.cacheKey })
    expect(callLlmJsonMock).toHaveBeenCalledTimes(1)

    // LLM 返回合法 JSON → 后台 Job 写缓存 → poll 返回 done
    resolveLlm(JSON.stringify(VALID_RESPONSE))
    await vi.waitFor(
      async () => {
        const poll = await pollRenderHtmlJob(started.cacheKey, "ws-1")
        expect(poll.status).toBe("done")
      },
      { timeout: 2000, interval: 10 },
    )
    const done = await pollRenderHtmlJob(started.cacheKey, "ws-1")
    assertDone(done)
    // 结果已持久化（upsert 收到 RenderHtmlResponse 形状）
    expect(upsert).toHaveBeenCalledTimes(1)
    const body = upsert.mock.calls[0]?.[0]?.create.body as { topic: string }
    expect(body.topic).toBe("储能行业研究")
  })

  it("缓存命中：直接返回 done，零 LLM 调用（读边界校验并补全 zod 默认值）", async () => {
    findFirst.mockResolvedValue({ id: "row1", body: VALID_RESPONSE } as never)
    const started = await startRenderHtmlJob(PARAMS)
    expect(started.status).toBe("done")
    if (started.status !== "done") return
    expect(started.data.topic).toBe("储能行业研究")
    expect(Array.isArray(started.data.sections)).toBe(true)
    // zod default 已补全（读边界归一化的证据）
    expect(started.data.sections[0]).toMatchObject({ id: "s1", chartType: "bar" })
    expect(callLlmJsonMock).not.toHaveBeenCalled()
  })

  it("损坏/过期 schema 的缓存行：视为 miss 走 LLM 重新生成（自愈，不透传坏形状）", async () => {
    callLlmJsonMock.mockResolvedValue(JSON.stringify(VALID_RESPONSE))
    // 第一次读：坏行（缺 sections）→ miss；重生成写缓存后读：好行 → done
    let stored: { id: string; body: unknown } | null = { id: "bad-row", body: { foo: "bar" } }
    findFirst.mockImplementation(async (args) =>
      args?.where?.workspaceId === "ws-1" ? stored : null,
    )
    upsert.mockImplementation(async (args) => {
      stored = { id: "row1", body: args.create.body }
      return stored as never
    })

    const started = await startRenderHtmlJob(PARAMS)
    expect(started.status).toBe("running")
    await vi.waitFor(
      async () => {
        const poll = await pollRenderHtmlJob((started as { cacheKey: string }).cacheKey, "ws-1")
        expect(poll.status).toBe("done")
      },
      { timeout: 2000, interval: 10 },
    )
    const done = await pollRenderHtmlJob((started as { cacheKey: string }).cacheKey, "ws-1")
    expect(done.status).toBe("done")
  })

  it("LLM 瞬时超时一次 → 自动重试第二次成功（修复同步版超时零第二次机会）", async () => {
    stubDbCache()
    callLlmJsonMock
      .mockRejectedValueOnce(new Error("Z.AI 请求超时（180 秒未响应）"))
      .mockResolvedValueOnce(JSON.stringify(VALID_RESPONSE))

    const started = await startRenderHtmlJob(PARAMS)
    expect(started.status).toBe("running")
    await vi.waitFor(
      async () => {
        const poll = await pollRenderHtmlJob((started as { cacheKey: string }).cacheKey, "ws-1")
        expect(poll.status).toBe("done")
      },
      { timeout: 2000, interval: 10 },
    )
    expect(callLlmJsonMock).toHaveBeenCalledTimes(2)
  })

  it("LLM 持续失败 → poll 返回 failed 且透出原始错误信息", async () => {
    callLlmJsonMock.mockRejectedValue(new Error("Z.AI 请求超时（180 秒未响应）"))
    findFirst.mockResolvedValue(null)

    const started = await startRenderHtmlJob(PARAMS)
    expect(started.status).toBe("running")
    const cacheKey = (started as { cacheKey: string }).cacheKey
    await vi.waitFor(
      async () => {
        const poll = await pollRenderHtmlJob(cacheKey, "ws-1")
        expect(poll.status).toBe("failed")
      },
      { timeout: 2000, interval: 10 },
    )
    const failed = await pollRenderHtmlJob(cacheKey, "ws-1")
    if (failed.status !== "failed") return
    expect(failed.error).toContain("请求超时")
    // 失败结果不写缓存（防把失败固化住）
    expect(upsert).not.toHaveBeenCalled()
    // 失败后重新 POST：立即重试新一轮 LLM（failed 保留期外可重启）
    callLlmJsonMock.mockResolvedValue(JSON.stringify(VALID_RESPONSE))
    stubDbCache()
    const retried = await startRenderHtmlJob(PARAMS)
    expect(retried.status).toBe("running")
  })

  it("跨 workspace 轮询隔离：ws-2 查询 ws-1 的 Job → not_found", async () => {
    stubDbCache()
    callLlmJsonMock.mockResolvedValue(JSON.stringify(VALID_RESPONSE))
    const started = await startRenderHtmlJob(PARAMS)
    const cacheKey = (started as { cacheKey: string }).cacheKey
    const cross = await pollRenderHtmlJob(cacheKey, "ws-其他租户")
    expect(cross.status).toBe("not_found")
  })

  it("cacheKey 对相同输入稳定、对不同输入变化（轮询寻址的前提）", () => {
    const a1 = renderHtmlCacheKey("ws-1", "syn", undefined, "deepseek-v4-flash")
    const a2 = renderHtmlCacheKey("ws-1", "syn", undefined, "deepseek-v4-flash")
    const b = renderHtmlCacheKey("ws-2", "syn", undefined, "deepseek-v4-flash")
    const c = renderHtmlCacheKey("ws-1", "syn-other", undefined, "deepseek-v4-flash")
    expect(a1).toBe(a2)
    expect(a1).not.toBe(b)
    expect(a1).not.toBe(c)
  })

  it("第五轮：cacheKey 必须含 prompt 版本盐——与旧版无盐公式必然不同，prompt 升级即令 30 天 TTL 内的旧缓存失效", () => {
    // 旧版公式（2026-09-02 之前）：无 pv 成分——prompt 改进后旧报告仍能命中缓存，
    // 是「四轮优化零改善」的第一根因。本断言保证该缺陷永不回潮。
    const legacyKey = createHash("sha256")
      .update(JSON.stringify({ w: "ws-1", s: "syn", l: "", m: "deepseek-v4-flash" }))
      .digest("hex")
    const current = renderHtmlCacheKey("ws-1", "syn", undefined, "deepseek-v4-flash")
    expect(current).toMatch(/^[a-f0-9]{64}$/)
    expect(current).not.toBe(legacyKey)
  })

  it("第五轮：超长 synthesis 截断改为「头部+尾部」双保留（矩阵/评分/时间线素材不再被头部截断饿死）", async () => {
    stubDbCache()
    callLlmJsonMock.mockResolvedValue(JSON.stringify(VALID_RESPONSE))
    const longSynthesis =
      `${"头".repeat(20_000)}${"中".repeat(10_000)}${"尾".repeat(6_000)}`
    const started = await startRenderHtmlJob({ ...PARAMS, synthesis: longSynthesis })
    expect(started.status).toBe("running")
    await vi.waitFor(
      async () => {
        const poll = await pollRenderHtmlJob((started as { cacheKey: string }).cacheKey, "ws-1")
        expect(poll.status).toBe("done")
      },
      { timeout: 2000, interval: 10 },
    )
    const call = callLlmJsonMock.mock.calls[0]?.[0]
    const userPrompt = (call as { userPrompt?: string } | undefined)?.userPrompt ?? ""
    expect(userPrompt).toContain("头头头") // 头部保留
    expect(userPrompt).toContain("尾尾尾") // 尾部保留（旧实现只留头部，尾部素材全丢）
    expect(userPrompt).not.toContain("中中中中中中") // 中段被截
    expect(userPrompt).toContain("中段内容因篇幅截断") // 截断标记，防 LLM 把断口当连续正文
    // 截断警示语进入 warnings（用户可感知仅基于节选生成）
    const poll = await pollRenderHtmlJob((started as { cacheKey: string }).cacheKey, "ws-1")
    if (poll.status !== "done") return
    expect(poll.data.warnings.join("\n")).toContain("开头与结尾")
  })
})

function assertDone(poll: { status: string } & Record<string, unknown>): asserts poll is {
  status: "done"
  data: typeof VALID_RESPONSE
} {
  expect(poll.status).toBe("done")
}
