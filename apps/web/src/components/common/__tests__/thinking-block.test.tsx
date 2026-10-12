import { describe, it, expect, afterEach } from "vitest"
import { render, cleanup, fireEvent } from "@testing-library/react"
import { ThinkingBlock } from "../thinking-block"

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

const SAMPLE = "用户询问出行注意事项，我需要考虑季节因素与当地气温差异。"
const SAMPLE_MORE = SAMPLE + "此外还需要提醒时差与生物钟调整。"

function getButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('[data-testid="thinking-block"] button')
  expect(button).not.toBeNull()
  return button as HTMLButtonElement
}

function expectExpanded(container: HTMLElement, expanded: boolean) {
  expect(getButton(container).getAttribute("aria-expanded")).toBe(String(expanded))
}

describe("ThinkingBlock 自动展开策略（P3⑫）", () => {
  it("流式 + thinkingActive=true：内容增长时自动展开", () => {
    const { container, rerender } = render(<ThinkingBlock thinking={SAMPLE} isStreaming thinkingActive />)
    expectExpanded(container, true)

    rerender(<ThinkingBlock thinking={SAMPLE_MORE} isStreaming thinkingActive />)
    expectExpanded(container, true)
  })

  it("流式中 thinkingActive 变 false（正文开始）：自动折叠", () => {
    const { container, rerender } = render(<ThinkingBlock thinking={SAMPLE} isStreaming thinkingActive />)
    expectExpanded(container, true)

    rerender(<ThinkingBlock thinking={SAMPLE} isStreaming thinkingActive={false} />)
    expectExpanded(container, false)
  })

  it("isStreaming 结束：自动折叠", () => {
    const { container, rerender } = render(<ThinkingBlock thinking={SAMPLE} isStreaming thinkingActive />)
    expectExpanded(container, true)

    rerender(<ThinkingBlock thinking={SAMPLE} isStreaming={false} />)
    expectExpanded(container, false)
  })

  it("用户手动折叠后：不再自动干预（即使 thinkingActive 仍为 true）", () => {
    const { container, rerender } = render(<ThinkingBlock thinking={SAMPLE} isStreaming thinkingActive />)
    expectExpanded(container, true)

    fireEvent.click(getButton(container))
    expectExpanded(container, false)

    // 内容继续增长也不重新展开
    rerender(<ThinkingBlock thinking={SAMPLE_MORE} isStreaming thinkingActive />)
    expectExpanded(container, false)
  })

  it("非流式（历史消息）：默认折叠且不自动展开", () => {
    const { container, rerender } = render(<ThinkingBlock thinking={SAMPLE} />)
    expectExpanded(container, false)

    // 内容变化（如重新提取）也不展开
    rerender(<ThinkingBlock thinking={SAMPLE_MORE} />)
    expectExpanded(container, false)
  })

  it("手动展开后记忆到 sessionStorage；重挂载（同内容）恢复展开态", () => {
    const first = render(<ThinkingBlock thinking={SAMPLE} />)
    expectExpanded(first.container, false)

    fireEvent.click(getButton(first.container))
    expectExpanded(first.container, true)
    first.unmount()

    const second = render(<ThinkingBlock thinking={SAMPLE} />)
    expectExpanded(second.container, true)
  })

  it("thinking 为空时不渲染任何内容", () => {
    const { container } = render(<ThinkingBlock thinking="" isStreaming thinkingActive />)
    expect(container.querySelector('[data-testid="thinking-block"]')).toBeNull()
  })
})
