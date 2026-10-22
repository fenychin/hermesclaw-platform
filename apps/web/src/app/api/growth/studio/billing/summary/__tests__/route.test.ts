// @vitest-environment node
/**
 * 消耗核算汇总 API 单测（RMB 透明化）
 *
 * 覆盖：快照优先 / USD 回补换算 / 入口分类 / 聚合口径
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { prisma } from "@/lib/prisma"

const { GET } = await import("../route")

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    generationJob: { findMany: vi.fn() },
  },
}))

const jobMock = vi.mocked(prisma.generationJob, true)

function job(overrides: Record<string, unknown>) {
  return {
    id: "job-1",
    jobType: "image",
    model: "gpt-image-2-5-flare",
    status: "SUCCEEDED",
    actualCost: null,
    costEstimate: null,
    createdAt: new Date("2026-09-28T10:00:00Z"),
    scriptId: null,
    campaignId: null,
    templateId: null,
    inputSnapshot: null,
    ...overrides,
  }
}

beforeEach(() => {
  jobMock.findMany.mockReset().mockResolvedValue([])
})

describe("billing/summary GET", () => {
  it("快照优先：inputSnapshot.billing.totalCny 直接结算", async () => {
    jobMock.findMany.mockResolvedValueOnce([
      job({
        id: "job-snap",
        inputSnapshot: { billing: { fxRate: 7.2, overheadRate: 0.2, unitCny: 0.95, totalCny: 0.95 } },
      }),
    ] as never)

    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as { data: { kpi: { totalCny: number }; byModel: Array<{ model: string; cny: number }> } }

    expect(json.data.kpi.totalCny).toBeCloseTo(0.95, 4)
    expect(json.data.byModel[0]).toMatchObject({ model: "gpt-image-2-5-flare", count: 1 })
  })

  it("无快照回补：actualCost USD × 汇率 × 1+损耗；入口分类 template/script/prompt", async () => {
    jobMock.findMany.mockResolvedValueOnce([
      job({ id: "j-tpl", actualCost: 0.11, templateId: "tpl-1" }),
      job({ id: "j-scr", actualCost: 0.11, scriptId: "script-1", model: "mock-model-v1" }),
      job({ id: "j-prm", actualCost: 0, costEstimate: 0, model: "gpt-image-2" }),
    ] as never)

    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as {
      data: {
        kpi: { totalCny: number; jobCount: number }
        byMode: Array<{ mode: string; count: number }>
        recent: Array<{ id: string; mode: string }>
      }
    }

    // j-tpl/j-scr：0.11×7.2×1.2=0.9504；j-prm：actualCost/costEstimate 均 0 → 目录价回补 0.05×7.2×1.2=0.432
    expect(json.data.kpi.jobCount).toBe(3)
    expect(json.data.kpi.totalCny).toBeCloseTo(0.9504 * 2 + 0.432, 3)
    const modes = Object.fromEntries(json.data.byMode.map((r) => [r.mode, r.count]))
    expect(modes).toEqual({ template: 1, script: 1, prompt: 1 })
  })

  it("空数据 → 零 KPI + 计价参数披露", async () => {
    const res = await GET(new Request("http://localhost/x"))
    const json = (await res.json()) as { data: { kpi: unknown; pricing: { fxRate: number; overheadRate: number } } }
    expect(json.data.kpi).toMatchObject({ totalCny: 0, monthCny: 0, jobCount: 0 })
    expect(json.data.pricing).toMatchObject({ fxRate: 7.2, overheadRate: 0.2 })
  })
})
