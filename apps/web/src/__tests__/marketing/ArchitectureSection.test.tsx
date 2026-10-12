/**
 * ArchitectureSection 组件单元测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import { ArchitectureSection } from "@/components/marketing/ArchitectureSection"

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

describe("ArchitectureSection", () => {
  it("renders all three domain layers", () => {
    render(<ArchitectureSection />)
    expect(screen.getByTestId("arch-layer-hermes")).toBeInTheDocument()
    expect(screen.getByTestId("arch-layer-openclaw")).toBeInTheDocument()
    expect(screen.getByTestId("arch-layer-industry")).toBeInTheDocument()
  })

  it("renders arch-loop section", () => {
    render(<ArchitectureSection />)
    expect(screen.getByTestId("arch-loop")).toBeInTheDocument()
  })

  it("displays 'TaskEnvelope' text", () => {
    render(<ArchitectureSection />)
    expect(screen.getByText("TaskEnvelope")).toBeInTheDocument()
  })

  it("renders full domain card titles", () => {
    render(<ArchitectureSection />)
    expect(screen.getByText("ORRIX Core — 控制内核")).toBeInTheDocument()
    expect(screen.getByText("ORRIX Edge — 执行运行时")).toBeInTheDocument()
    expect(screen.getByText("ORRIX Pack — 行业插件层")).toBeInTheDocument()
  })
})
