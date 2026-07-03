// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import { SearchEvidenceDrawer } from "../search-evidence-drawer"
import type { SearchRunSnapshot } from "@/hooks/use-search-run"

// sonner 用到的 toast 全局调用在本测试不需要触发
vi.mock("sonner", () => ({
  toast: vi.fn(),
}))

const baseSnapshot: SearchRunSnapshot = {
  taskId: "search-abc",
  traceId: "trace-abc",
  phase: "failed",
  riskLevel: "L3_high",
  sourceUrls: ["https://example.com/a", "https://example.com/b"],
  resultSnippets: [],
  failureReason: "captcha_handoff_triggered",
  errorMessage: "本次搜索遇到验证码",
  handoffUrl: null,
  approvalCheckpointId: "cp-1",
  durationMs: 12_345,
}

describe("SearchEvidenceDrawer —— 证据抽屉", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("open=true 时渲染抽屉本体", () => {
    render(
      <SearchEvidenceDrawer
        open
        onClose={() => {}}
        snapshot={baseSnapshot}
      />,
    )
    expect(screen.getByLabelText("搜索证据抽屉")).toBeTruthy()
    expect(screen.getByText("搜索证据")).toBeTruthy()
  })

  it("open=false 时不渲染", () => {
    const { container } = render(
      <SearchEvidenceDrawer
        open={false}
        onClose={() => {}}
        snapshot={baseSnapshot}
      />,
    )
    expect(container.querySelector('[aria-label="搜索证据抽屉"]')).toBeNull()
  })

  it("展示任务标识 taskId/traceId 与风险等级", () => {
    render(
      <SearchEvidenceDrawer
        open
        onClose={() => {}}
        snapshot={baseSnapshot}
      />,
    )
    expect(screen.getByText("search-abc")).toBeTruthy()
    expect(screen.getByText("trace-abc")).toBeTruthy()
    expect(screen.getByText("L3_high")).toBeTruthy()
  })

  it("来源列表只展示截断的 URL", () => {
    render(
      <SearchEvidenceDrawer
        open
        onClose={() => {}}
        snapshot={{
          ...baseSnapshot,
          sourceUrls: ["https://example.com/x", "https://example.com/y"],
        }}
      />,
    )
    expect(screen.getByText("抓取来源（2）")).toBeTruthy()
    // 容器内能找到 example.com/x
    expect(screen.getAllByText(/example\.com/).length).toBeGreaterThan(0)
  })

  it("failure 段显示原因+描述", () => {
    render(
      <SearchEvidenceDrawer
        open
        onClose={() => {}}
        snapshot={baseSnapshot}
      />,
    )
    expect(screen.getByText("captcha_handoff_triggered")).toBeTruthy()
    expect(screen.getByText("本次搜索遇到验证码")).toBeTruthy()
  })

  it("无失败原因时不渲染 failure 段", () => {
    render(
      <SearchEvidenceDrawer
        open
        onClose={() => {}}
        snapshot={{
          ...baseSnapshot,
          phase: "succeeded",
          failureReason: null,
          errorMessage: null,
          approvalCheckpointId: null,
        }}
      />,
    )
    expect(screen.queryByText("失败原因")).toBeNull()
  })
})
