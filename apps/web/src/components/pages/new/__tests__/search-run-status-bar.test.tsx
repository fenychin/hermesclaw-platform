// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { SearchRunStatusBar } from "../search-run-status-bar"
import type { SearchRunSnapshot } from "@/hooks/use-search-run"

const baseSnapshot: SearchRunSnapshot = {
  taskId: null,
  phase: "idle",
  riskLevel: null,
  sourceUrls: [],
  resultSnippets: [],
  failureReason: null,
  errorMessage: null,
  handoffUrl: null,
  approvalCheckpointId: null,
  traceId: null,
  durationMs: null,
}

describe("SearchRunStatusBar —— 6 状态条", () => {
  it("idle 时不渲染", () => {
    const { container } = render(
      <SearchRunStatusBar snapshot={{ ...baseSnapshot, phase: "idle" }} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it("running 状态显示『正在执行』", () => {
    render(
      <SearchRunStatusBar
        snapshot={{
          ...baseSnapshot,
          phase: "running",
          taskId: "search-1",
        }}
      />,
    )
    expect(screen.getByText("正在执行")).toBeTruthy()
  })

  it("handoff_required + 点击触发 onClickApproval", () => {
    const onClickApproval = vi.fn()
    render(
      <SearchRunStatusBar
        snapshot={{
          ...baseSnapshot,
          phase: "handoff_required",
          approvalCheckpointId: "cp-1",
        }}
        onClickApproval={onClickApproval}
      />,
    )
    fireEvent.click(screen.getByText("查看审批"))
    expect(onClickApproval).toHaveBeenCalledTimes(1)
  })

  it("failed 状态显示查看失败原因按钮", () => {
    const onOpenEvidence = vi.fn()
    render(
      <SearchRunStatusBar
        snapshot={{
          ...baseSnapshot,
          phase: "failed",
          failureReason: "captcha_handoff_triggered",
          errorMessage: "需要您接管",
        }}
        onOpenEvidence={onOpenEvidence}
      />,
    )
    fireEvent.click(screen.getByText("查看失败原因"))
    expect(onOpenEvidence).toHaveBeenCalledTimes(1)
  })

  it("succeeded 状态显示来源数与展开证据", () => {
    render(
      <SearchRunStatusBar
        snapshot={{
          ...baseSnapshot,
          phase: "succeeded",
          sourceUrls: ["a.com", "b.com", "c.com"],
        }}
        onOpenEvidence={() => {}}
      />,
    )
    expect(screen.getByText(/3 源/)).toBeTruthy()
  })
})
