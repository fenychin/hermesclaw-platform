// @vitest-environment jsdom
/**
 * R5 回归测试 — MarkdownErrorBoundary 降级 + chunk 加载失败修复
 *
 * 背景：
 * - 旧实现 MarkdownErrorBoundary 一旦 hasError=true 永久降级，
 *   即使 next/dynamic chunk 后续可加载也无法恢复（用户被迫刷新页面）。
 * - 旧实现降级时通过 `this.props.children.props.content` 反推 content，
 *   跨 React 版本不稳定（React 19+ children props 不可枚举）。
 * - 旧实现只 console.warn(error.message)，无结构化审计日志。
 *
 * R5 修复策略：
 * - 错误边界增加 `content` prop：降级时直接读取，无需从 children 反推
 * - 内容变化时重置 hasError：允许 chunk 加载失败后随内容更新自动重试
 * - 写审计日志 `conversation.render.fallback_used`（dev console.warn）
 *
 * 测试覆盖：
 * - 渲染异常 → 降级 <pre> + 黄色警告条 + 原文内容
 * - 审计日志 `conversation.render.fallback_used` 写入
 * - 内容变化后自动重置 → 重新渲染（chunk 加载重试）
 * - 正常渲染不触发降级
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor, cleanup } from "@testing-library/react"
import { createElement } from "react"

// === R5 关键：用 vi.hoisted 创建可变状态 + mock next/dynamic ===
// vi.mock 工厂在模块加载时执行（早于 import），必须用 vi.hoisted 提升状态
const mockState = vi.hoisted(() => ({
  shouldThrow: false,
  throwCount: 0,
  renderCount: 0,
}))

// mock next/dynamic：返回同步组件（绕过 setup.ts 的异步 loading），
// 组件在渲染期根据 mockState.shouldThrow 抛错或正常渲染，
// 触发 MarkdownErrorBoundary 的 componentDidCatch
vi.mock("next/dynamic", () => ({
  __esModule: true,
  default: (_loader: unknown, _options?: unknown) => {
    // 返回组件本身（不是渲染结果）—— next/dynamic 返回的是一个组件
    return function MockDynamic(props: { content: string; isStreaming?: boolean }) {
      mockState.renderCount++
      if (mockState.shouldThrow) {
        mockState.throwCount++
        throw new Error(`mock streamdown render error #${mockState.throwCount}`)
      }
      return createElement(
        "div",
        { "data-testid": "mock-streamdown", "data-streamdown": "root" },
        props.content,
      )
    }
  },
}))

import { MarkdownRenderer } from "../markdown-renderer"

beforeEach(() => {
  mockState.shouldThrow = false
  mockState.throwCount = 0
  mockState.renderCount = 0
})

afterEach(() => cleanup())

describe("R5 — MarkdownErrorBoundary 降级行为", () => {
  it("渲染异常时降级为 <pre> + 黄色警告条 + 原文内容", () => {
    mockState.shouldThrow = true
    const content = "# 测试标题\n\n这是 **加粗** 内容"
    render(<MarkdownRenderer content={content} />)

    // 降级提示文案
    expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()
    // 原文内容保留在 <pre> 中
    const pre = document.querySelector("pre")
    expect(pre).toBeTruthy()
    expect(pre?.textContent).toContain("# 测试标题")
    expect(pre?.textContent).toContain("**加粗**")
    // 警告条样式（warning 主题边框）— border-warning/30 在外层容器 div 上
    // （v3 主题迁移：amber-500/30 → border-warning/30）
    const warningBar = screen.getByText("Markdown 渲染失败，以下为原始文本").closest("div")?.parentElement
    expect(warningBar?.className).toContain("border-warning/30")
  })

  it("渲染异常时写审计日志 conversation.render.fallback_used", () => {
    mockState.shouldThrow = true
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    render(<MarkdownRenderer content="测试审计日志内容" />)

    // 审计日志写入
    expect(consoleWarnSpy).toHaveBeenCalledTimes(1)
    const warnCall = consoleWarnSpy.mock.calls[0]
    expect(warnCall[0]).toBe("[MarkdownRenderer] 渲染异常，降级为纯文本:")
    // 审计 payload 包含 action / reason / contentLength / timestamp
    const auditPayload = warnCall[1] as Record<string, unknown>
    expect(auditPayload.action).toBe("conversation.render.fallback_used")
    expect(typeof auditPayload.reason).toBe("string")
    expect(auditPayload.reason).toContain("mock streamdown render error")
    expect(typeof auditPayload.contentLength).toBe("number")
    expect(auditPayload.contentLength).toBe(8) // "测试审计日志内容".length === 8
    expect(typeof auditPayload.timestamp).toBe("string")
    // 关键：审计日志不记录正文内容（隐私保护）
    expect(JSON.stringify(auditPayload)).not.toContain("测试审计日志内容")

    consoleWarnSpy.mockRestore()
  })

  it("正常渲染不触发降级（不写审计日志）", () => {
    mockState.shouldThrow = false
    const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    render(<MarkdownRenderer content="# 正常内容" />)

    // 不应出现降级提示
    expect(screen.queryByText("Markdown 渲染失败，以下为原始文本")).not.toBeInTheDocument()
    // 不应写审计日志
    expect(consoleWarnSpy).not.toHaveBeenCalled()

    consoleWarnSpy.mockRestore()
  })
})

describe("R5 — 内容变化时重置 hasError（chunk 加载失败自动重试）", () => {
  it("首次渲染失败 → 内容变化后自动重置 → 重新渲染成功", async () => {
    // 首次渲染抛错
    mockState.shouldThrow = true
    const { rerender } = render(<MarkdownRenderer content="第一次内容（会失败）" />)

    // 降级状态
    expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()
    expect(mockState.throwCount).toBeGreaterThanOrEqual(1)

    // 内容变化后，shouldThrow 关闭 → 应自动重置 hasError 并重新渲染
    mockState.shouldThrow = false
    const renderCountBefore = mockState.renderCount
    rerender(<MarkdownRenderer content="第二次内容（应成功）" />)

    // 降级提示消失，正常渲染出现
    await waitFor(() => {
      expect(screen.queryByText("Markdown 渲染失败，以下为原始文本")).not.toBeInTheDocument()
    })
    // mock Streamdown 被重新调用（chunk 加载重试）
    expect(mockState.renderCount).toBeGreaterThan(renderCountBefore)
    // 新内容渲染出来
    expect(screen.getByTestId("mock-streamdown").textContent).toContain("第二次内容（应成功）")
  })

  it("首次渲染失败 → 相同内容不触发重置（避免无限重试循环）", () => {
    mockState.shouldThrow = true
    const sameContent = "相同的内容"
    const { rerender } = render(<MarkdownRenderer content={sameContent} />)

    expect(mockState.throwCount).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()

    // 相同内容重新渲染：不应触发 Streamdown 重新调用（避免无限重试）
    const throwCountBefore = mockState.throwCount
    rerender(<MarkdownRenderer content={sameContent} />)
    expect(mockState.throwCount).toBe(throwCountBefore) // 没有额外抛错
    // 仍是降级状态
    expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()
  })

  it("首次渲染失败 → 内容变化但仍然失败 → 保持降级状态", async () => {
    mockState.shouldThrow = true
    const { rerender } = render(<MarkdownRenderer content="第一次内容" />)

    expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()

    // 内容变化，但 shouldThrow 仍为 true → 应该重试 + 再次失败
    rerender(<MarkdownRenderer content="第二次内容" />)

    // 重试后再次失败，仍处于降级状态（显示第二次内容的原文）
    await waitFor(() => {
      expect(screen.getByText("Markdown 渲染失败，以下为原始文本")).toBeInTheDocument()
    })
    const pre = document.querySelector("pre")
    expect(pre?.textContent).toContain("第二次内容")
  })
})
