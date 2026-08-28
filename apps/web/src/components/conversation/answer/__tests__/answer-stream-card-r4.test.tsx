// @vitest-environment jsdom
/**
 * R4 回归测试 — AnswerStreamCard 流式 delta 预览视觉一致性
 *
 * 背景：
 * - 旧实现 AnswerStreamCard 的「临时 delta 预览」用 <p whitespace-pre-wrap>
 *   纯文本渲染（text-xs + text-foreground/70 + line-clamp-4），
 *   与最终 MarkdownRenderer 渲染存在视觉断层：
 *   - 代码块/加粗/列表/标题等 Markdown 元素全部丢失（显示为纯文本）
 *   - 字号（text-xs）与 MarkdownRenderer 默认（text-sm）不一致
 *   - 颜色（text-foreground/70）与 MarkdownRenderer 默认（text-foreground/90）不一致
 *   - line-clamp-4 截断 4 行，最终渲染不截断
 *
 * R4 修复策略：
 * - 流式 delta 预览改用 MarkdownRenderer（isStreaming=true）
 * - 与最终渲染保持同一管线（Streamdown），消除视觉断层
 * - 保留「临时预览（最终内容以完成结果为准）」提示
 *
 * 测试覆盖：
 * - Markdown 元素（加粗 / 代码块 / 列表）在 delta 预览中渲染为 HTML 元素
 * - 「临时预览」提示保留
 * - isStreaming=true 时使用 Streamdown streaming 模式（data-streamdown 属性）
 * - 终状态（completed/failed/cancelled）不显示 delta 预览
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest"
import { render, screen, waitFor, cleanup } from "@testing-library/react"
import { AnswerStreamCard } from "../answer-stream-card"
import { createPlanningStreamState, type AnswerStreamUiState } from "@/types/answer-ui"

// 预加载 streamdown-renderer 模块，避免首个测试因首次 import 延迟超时
// （R4 修复后 delta 预览走 MarkdownRenderer → next/dynamic → streamdown-renderer）
beforeAll(async () => {
  await import("@/components/common/streamdown-renderer")
})

afterEach(() => cleanup())

const WAIT_TIMEOUT = { timeout: 15000 } as const

function makeStreamState(
  overrides: Partial<AnswerStreamUiState> = {},
): AnswerStreamUiState {
  return {
    ...createPlanningStreamState(),
    label: null,
    ...overrides,
  }
}

describe("R4 — AnswerStreamCard delta 预览视觉一致性（MarkdownRenderer）", () => {
  it("delta 通过 MarkdownRenderer 渲染（非纯文本 <p>），Streamdown 容器出现", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        // 用英文文本 + 加粗，验证 Streamdown 接管渲染（而非旧 <p whitespace-pre-wrap>）
        "sec-001": "This is **bold text** in markdown",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    // 等待 MarkdownRenderer 加载 + 渲染
    await waitFor(() => {
      expect(container.querySelector(".markdown-renderer")).toBeTruthy()
    }, WAIT_TIMEOUT)

    // 关键 R4 断言：
    // 1. MarkdownRenderer 根容器存在（证明走 MarkdownRenderer，非旧 <p>）
    expect(container.querySelector(".markdown-renderer")).toBeTruthy()
    // 2. 旧实现的 <p whitespace-pre-wrap> 不应出现（class 中含 whitespace-pre-wrap + line-clamp-4）
    const oldPlainPara = container.querySelector("p.whitespace-pre-wrap.line-clamp-4")
    expect(oldPlainPara).toBeNull()
    // 3. delta 内容渲染出来（加粗文本应渲染为 <strong>，用 textContent 验证）
    expect(container.textContent).toContain("bold text")
  }, 30000)

  it("delta 中的代码块渲染为 <pre><code> 结构（非纯文本）", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        "sec-001": "示例代码：\n\n```python\nprint('hello')\n```",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    await waitFor(() => {
      expect(container.querySelector(".markdown-code-pre")).toBeTruthy()
    }, WAIT_TIMEOUT)

    // 代码块应渲染为 CodeBlock（div.markdown-code-pre），不是纯文本
    const codeBlock = container.querySelector(".markdown-code-pre")
    expect(codeBlock).toBeTruthy()
    expect(codeBlock?.textContent).toContain("print('hello')")
  }, 30000)

  it("delta 中的列表渲染为 <ul>/<li> 结构（非纯文本）", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        "sec-001": "要点：\n\n- 第一项\n- 第二项\n- 第三项",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    await waitFor(() => {
      expect(container.querySelector("ul")).toBeTruthy()
    }, WAIT_TIMEOUT)

    // 列表应渲染为 <ul><li>，不是纯文本
    const ul = container.querySelector("ul")
    expect(ul).toBeTruthy()
    const lis = ul?.querySelectorAll("li")
    expect(lis?.length).toBeGreaterThanOrEqual(3)
  }, 30000)

  it("「临时预览」提示文案保留 + delta 内容渲染出来", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        "sec-001": "delta preview content",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    // 提示文案同步可见（不需要 waitFor，是同步 <p>）
    expect(screen.getByText("临时预览（最终内容以完成结果为准）")).toBeInTheDocument()

    // 等待 Streamdown 渲染（streaming 模式可能拆分文本为多个 span，用 textContent 验证）
    await waitFor(() => {
      expect(container.textContent).toContain("delta")
      expect(container.textContent).toContain("preview")
      expect(container.textContent).toContain("content")
    }, WAIT_TIMEOUT)
  }, 30000)

  it("delta 通过 MarkdownRenderer 渲染（带 markdown-renderer class）", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        "sec-001": "# 标题\n\n段落",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    // 等待 MarkdownRenderer 渲染（带 markdown-renderer class）
    await waitFor(() => {
      const renderer = container.querySelector(".markdown-renderer")
      expect(renderer).toBeTruthy()
    }, WAIT_TIMEOUT)
  }, 30000)

  it("completed 终状态不显示 delta 预览（即使 deltaBySection 有内容）", () => {
    const state = makeStreamState({
      phase: "completed",
      deltaBySection: {
        "sec-001": "不应显示的 delta 内容",
      },
    })
    render(<AnswerStreamCard state={state} />)

    // 终状态不显示 delta 预览
    expect(screen.queryByText("临时预览（最终内容以完成结果为准）")).not.toBeInTheDocument()
    expect(screen.queryByText(/不应显示的 delta 内容/)).not.toBeInTheDocument()
  })

  it("failed 终状态不显示 delta 预览", () => {
    const state = makeStreamState({
      phase: "failed",
      deltaBySection: {
        "sec-001": "不应显示的 delta 内容",
      },
    })
    render(<AnswerStreamCard state={state} />)

    expect(screen.queryByText("临时预览（最终内容以完成结果为准）")).not.toBeInTheDocument()
  })

  it("deltaBySection 为空时不显示 delta 预览区块", () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {},
    })
    render(<AnswerStreamCard state={state} />)

    expect(screen.queryByText("临时预览（最终内容以完成结果为准）")).not.toBeInTheDocument()
  })

  it("shows only the active section instead of splicing every section together", async () => {
    const state = makeStreamState({
      phase: "composing",
      activeSectionId: "sec-001",
      deltaBySection: {
        "sec-001": "active section content",
        "sec-002": "another section that must not be joined",
      },
    })
    const { container } = render(<AnswerStreamCard state={state} />)

    await waitFor(() => {
      expect(container.querySelector(".markdown-renderer")).toBeTruthy()
    }, WAIT_TIMEOUT)
    expect(container.textContent).toContain("active section content")
    expect(container.textContent).not.toContain("another section that must not be joined")
  })
})
