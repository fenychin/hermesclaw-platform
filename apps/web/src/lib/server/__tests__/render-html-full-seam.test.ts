/**
 * render-html 全链路集成测试：真实 POST/GET 路由 handler + 真实客户端轮询 helper。
 * 只 mock prisma（缓存表）/ llm-provider（生成）/ withRBAC（鉴权透传），
 * 覆盖「POST 启动 → GET 轮询 → 客户端 buildHtmlFromSections」每一跳的信封形状，
 * 防止类似 "Cannot read properties of undefined (reading 'map')" 的形状错位回归。
 */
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
// 鉴权透传：仅验证业务信封，RBAC 由专门测试覆盖
vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: unknown) => handler,
}))
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async () => ({})),
}))

import { prisma } from "@/lib/prisma"
import { callLlmJson } from "@/lib/server/llm-provider"
import { POST, GET } from "@/app/api/search/research/render-html/route"
import { startAndPollRenderHtml } from "@/lib/research/render-html-poll"
import { buildHtmlFromSections } from "@/lib/server/research/build-html-from-sections"

const findFirst = vi.mocked(prisma.researchRenderCache.findFirst)
const upsert = vi.mocked(prisma.researchRenderCache.upsert)
const callLlmJsonMock = vi.mocked(callLlmJson)

const CTX = { userId: "u1", workspaceId: "ws-1", role: "MEMBER" } as never

/** 把 fetch 映射到真实 route handler（POST/GET），模拟 Next 请求分发（补全相对 URL） */
function routeFetcher(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = String(input)
  const absolute = raw.startsWith("http") ? raw : `http://localhost${raw}`
  const req = new Request(absolute, init)
  const url = new URL(req.url)
  if (url.pathname.endsWith("/render-html") && (init?.method ?? "GET") === "POST") {
    return POST(req, CTX)
  }
  if (url.searchParams.has("key")) {
    return GET(req, CTX)
  }
  return Promise.reject(new Error(`unrouted: ${req.method} ${url.pathname}`))
}

const VALID_LLM_OUTPUT = JSON.stringify({
  topic: "储能行业研究",
  kpiMetrics: [],
  sections: [
    {
      id: "s1",
      title: "行业格局",
      summary: "格局摘要",
      bullets: ["要点一"],
      chartType: "bar",
      barChart: [{ label: "宁德时代", value: 37, display: "37%" }],
    },
  ],
  warnings: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  let stored: { id: string; body: unknown } | null = null
  findFirst.mockImplementation(async (args) =>
    args?.where?.workspaceId === "ws-1" ? stored : null,
  )
  upsert.mockImplementation(async (args) => {
    stored = { id: "row1", body: args.create.body }
    return stored as never
  })
})

describe("render-html 全链路（路由 + 客户端 helper + 渲染）", () => {
  it("POST 启动 → 轮询 done → sections 完整可渲染", async () => {
    callLlmJsonMock.mockResolvedValue(VALID_LLM_OUTPUT)

    const data = await startAndPollRenderHtml(
      { synthesis: "# 报告", topic: "储能行业研究", sourceUrls: [] },
      { fetcher: routeFetcher, sleep: () => Promise.resolve(), intervalMs: 1 },
    )

    // 客户端拿到的 data 必须具备渲染所需形状
    expect(Array.isArray(data.sections)).toBe(true)
    expect(data.sections.length).toBeGreaterThan(0)
    expect(Array.isArray(data.warnings)).toBe(true)
    // 真实渲染函数不得崩溃（'map' 类回归红线）
    const html = buildHtmlFromSections(data.sections, data.kpiMetrics ?? [], data.topic, data.footnote)
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
  })

  it("缓存命中：POST 直接 done，前端零轮询即渲染", async () => {
    findFirst.mockResolvedValue({
      id: "row1",
      body: {
        topic: "储能行业研究",
        kpiMetrics: [],
        sections: [{ id: "s1", title: "格局", summary: "摘要", bullets: [] }],
        warnings: [],
        version: "1.2.0",
        generatedAt: new Date().toISOString(),
      },
    } as never)

    const data = await startAndPollRenderHtml(
      { synthesis: "# 报告", topic: "储能行业研究", sourceUrls: [] },
      { fetcher: routeFetcher, sleep: () => Promise.resolve(), intervalMs: 1 },
    )
    expect(Array.isArray(data.sections)).toBe(true)
    expect(callLlmJsonMock).not.toHaveBeenCalled()
  })
})
