// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import { AnswerTable } from "../answer-table"

afterEach(cleanup)

const table: AnswerViewModel["tables"][number] = {
  tableId: "tbl-layout",
  title: "布局测试",
  columns: ["状态", "说明"],
  rows: [["待审核", "这是一段较长的业务说明，应当在单元格内换行，而不是把表格撑开。"]],
  evidenceIds: [],
}

describe("AnswerTable layout", () => {
  it("keeps enum columns on one line while wrapping long text columns", () => {
    const { container } = render(<AnswerTable table={table} />)
    const headers = container.querySelectorAll("th")
    const cells = container.querySelectorAll("td")

    expect(headers[0]?.className).toContain("whitespace-nowrap")
    expect(headers[1]?.className).not.toContain("whitespace-nowrap")
    expect(cells[0]?.className).toContain("whitespace-nowrap")
    expect(cells[1]?.className).toContain("whitespace-pre-wrap")
    expect(cells[1]?.className).toContain("break-words")
  })

  it("shows a local scrolling hint only when the table overflows", async () => {
    const { container } = render(<AnswerTable table={table} />)
    const scroll = container.querySelector('[data-testid="answer-table-scroll"]')
    expect(scroll).toBeTruthy()
    expect(screen.queryByText("表格较宽，可左右滑动查看")).not.toBeInTheDocument()

    Object.defineProperty(scroll, "scrollWidth", { value: 640, configurable: true })
    Object.defineProperty(scroll, "clientWidth", { value: 320, configurable: true })
    act(() => {
      window.dispatchEvent(new Event("resize"))
    })

    await waitFor(() => {
      expect(screen.getByText("表格较宽，可左右滑动查看")).toBeInTheDocument()
    })
  })
})
