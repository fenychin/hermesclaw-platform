// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { SearchEntryBar } from "../search-entry-bar"

describe("SearchEntryBar —— MVP 入口条", () => {
  it("空输入时发送按钮禁用", () => {
    render(
      <SearchEntryBar value="" onChange={() => {}} onSubmit={() => {}} />,
    )
    const sendBtn = screen.getByRole("button", { name: "开始搜索" })
    expect(sendBtn).toBeDisabled()
  })

  it("有输入时点击发送触发 onSubmit", () => {
    const onSubmit = vi.fn()
    render(
      <SearchEntryBar
        value="Tesla 销量"
        onChange={() => {}}
        onSubmit={onSubmit}
      />,
    )
    const sendBtn = screen.getByRole("button", { name: "开始搜索" })
    fireEvent.click(sendBtn)
    expect(onSubmit).toHaveBeenCalledWith("Tesla 销量")
  })

  it("Enter 触发 send, Shift+Enter 不触发", () => {
    const onSubmit = vi.fn()
    render(
      <SearchEntryBar
        value="hi"
        onChange={() => {}}
        onSubmit={onSubmit}
      />,
    )
    const textarea = screen.getByPlaceholderText(/输入问题或粘贴网址/)
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledWith("hi")

    onSubmit.mockClear()
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("清空按钮调用 onChange('')", () => {
    const onChange = vi.fn()
    render(
      <SearchEntryBar
        value="to clear"
        onChange={onChange}
        onSubmit={() => {}}
      />,
    )
    const clearBtn = screen.getByRole("button", { name: "清空输入" })
    fireEvent.click(clearBtn)
    expect(onChange).toHaveBeenCalledWith("")
  })

  it("running=true 时显示停止按钮,不再有发送按钮", () => {
    render(
      <SearchEntryBar
        value="running query"
        onChange={() => {}}
        onSubmit={() => {}}
        onCancel={() => {}}
        running
      />,
    )
    expect(screen.queryByRole("button", { name: "开始搜索" })).toBeNull()
    expect(screen.getByRole("button", { name: "停止搜索" })).toBeTruthy()
  })

  it("running 态禁用 textarea 输入", () => {
    render(
      <SearchEntryBar
        value="..."
        onChange={() => {}}
        onSubmit={() => {}}
        running
      />,
    )
    const textarea = screen.getByPlaceholderText(/输入问题或粘贴网址/)
    expect(textarea).toBeDisabled()
  })

  it("onToggleLiveBrowser 渲染『实时浏览器』按钮", () => {
    render(
      <SearchEntryBar
        value="..."
        onChange={() => {}}
        onSubmit={() => {}}
        onToggleLiveBrowser={() => {}}
      />,
    )
    expect(screen.getByRole("button", { name: "切换 Live Browser 接管" })).toBeTruthy()
  })
})
