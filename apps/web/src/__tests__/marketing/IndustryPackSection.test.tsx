/**
 * IndustryPackSection 组件单元测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { IndustryPackSection } from "@/components/marketing/IndustryPackSection"

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
})

describe("IndustryPackSection", () => {
  it("renders only real pack tabs (aligned with industry-packs manifest)", () => {
    render(<IndustryPackSection />)
    // P1 修复（2026-07-30）：仅保留后端实际存在 manifest.yaml 的 foreign-trade
    expect(screen.getByTestId("industry-tab-foreign-trade")).toBeInTheDocument()
    // 虚构占位 tab 不得回归（P1 回归守卫）
    expect(screen.queryByTestId("industry-tab-medical")).not.toBeInTheDocument()
    expect(screen.queryByTestId("industry-tab-education")).not.toBeInTheDocument()
    expect(screen.queryByTestId("industry-tab-finance")).not.toBeInTheDocument()
  })

  it("shows pack detail panel", () => {
    render(<IndustryPackSection />)
    expect(screen.getByTestId("industry-pack-detail")).toBeInTheDocument()
  })

  it("default tab shows foreign-trade content", () => {
    render(<IndustryPackSection />)
    expect(screen.getByText("询盘跟进员")).toBeInTheDocument()
  })

  it("foreign-trade tab click keeps manifest-aligned content active", async () => {
    render(<IndustryPackSection />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId("industry-tab-foreign-trade"))

    expect(screen.getByText("询盘跟进员")).toBeInTheDocument()
    expect(screen.getByText("报价审批流")).toBeInTheDocument()
  })

  it("renders 'Industry Pack 不会侵入' note", () => {
    render(<IndustryPackSection />)
    expect(
      screen.getByText((c) => c.includes("不会侵入 ORRIX Core / ORRIX Edge 核心")),
    ).toBeInTheDocument()
  })
})
