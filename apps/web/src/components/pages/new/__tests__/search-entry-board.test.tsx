// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { SearchEntryBoard } from "../search-entry-board"

// sonner
vi.mock("sonner", () => ({
  toast: {
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(() => "toast-id"),
    dismiss: vi.fn(),
  },
}))

// mock ui-store —— setNewTopicInput 用闭包捕获被调用入参
let lastSetInput: string | null = null
vi.mock("@/stores/ui-store", () => ({
  useUiStore: (selector: (s: any) => unknown) =>
    selector({
      setNewTopicInput: (v: string) => {
        lastSetInput = v
      },
    }),
}))

// mock useSearchRun —— 不走真实 fetch,只暴露最简契约
const mockDispatch = vi.fn().mockResolvedValue(null)
const mockClear = vi.fn()
const mockRequestHandoff = vi.fn()

// 共享可变 snapshot,可在 beforeEach 中改 phase 模拟成功/失败
const mutableSnapshot: any = {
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

vi.mock("@/hooks/use-search-run", () => ({
  useSearchRun: () => ({
    snapshot: mutableSnapshot,
    dispatch: (...args: unknown[]) => mockDispatch(...args),
    requestHandoff: (...args: unknown[]) => mockRequestHandoff(...args),
    clear: mockClear,
    liveBrowserUrl: null,
  }),
}))

describe("SearchEntryBoard —— chat 顶部入口容器", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    lastSetInput = null
    mutableSnapshot.phase = "idle"
    mutableSnapshot.taskId = null
  })

  it("enabled=false 不渲染", () => {
    const { container } = render(<SearchEntryBoard enabled={false} />)
    expect(container.firstChild).toBeNull()
  })

  it("默认渲染折叠条（aria-expanded=false）", () => {
    render(<SearchEntryBoard enabled />)
    const toggle = screen.getByRole("button", { name: /展开联网搜索/ })
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
  })

  it("点击折叠条展开 + 出现 SearchEntryBar", () => {
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    expect(
      screen.getByRole("button", { name: "开始搜索" }),
    ).toBeTruthy()
  })

  it("选择『增强』档后发 → dispatch 收到 depth=enhanced", () => {
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    fireEvent.click(screen.getByRole("radio", { name: "增强" }))
    const textarea = screen.getByPlaceholderText(/输入问题或粘贴网址/)
    fireEvent.change(textarea, { target: { value: "Tesla 销量" } })
    fireEvent.click(screen.getByRole("button", { name: "开始搜索" }))

    expect(mockDispatch).toHaveBeenCalledTimes(1)
    const args = mockDispatch.mock.calls[0][0] as {
      query?: string
      depth?: "standard" | "enhanced"
    }
    expect(args.query).toBe("Tesla 销量")
    expect(args.depth).toBe("enhanced")
  })

  it("成功态展示『填入对话』与『关闭并重置』按钮", () => {
    mutableSnapshot.phase = "succeeded"
    mutableSnapshot.taskId = "search-1"
    mutableSnapshot.sourceUrls = ["https://a.com"]
    mutableSnapshot.riskLevel = "L1_low"
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    expect(screen.getByRole("button", { name: /填入对话/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /关闭并重置/ })).toBeTruthy()
  })

  it("点击『填入对话』把 evidence 摘要写入 ui-store.newTopicInput", () => {
    mutableSnapshot.phase = "succeeded"
    mutableSnapshot.taskId = "search-1"
    mutableSnapshot.sourceUrls = ["https://a.com", "https://b.com"]
    mutableSnapshot.riskLevel = "L1_low"
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    fireEvent.change(
      screen.getByPlaceholderText(/输入问题或粘贴网址/),
      { target: { value: "请帮我查 Tesla" } },
    )
    fireEvent.click(screen.getByRole("button", { name: /填入对话/ }))
    expect(lastSetInput).not.toBeNull()
    expect(lastSetInput).toContain("联网搜索结果已就绪")
    expect(lastSetInput).toContain("https://a.com")
    expect(lastSetInput).toContain("https://b.com")
    expect(lastSetInput).toContain("L1_low")
    expect(lastSetInput).toContain("请帮我查 Tesla")
  })

  it("失败态下关闭按钮仍可用", () => {
    mutableSnapshot.phase = "failed"
    mutableSnapshot.failureReason = "captcha_handoff_triggered"
    mutableSnapshot.errorMessage = "需要您接管"
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    expect(screen.getByRole("button", { name: /关闭并重置/ })).toBeTruthy()
  })

  it("点击关闭并重置调用 clear 并清空本地 query", () => {
    mutableSnapshot.phase = "succeeded"
    render(<SearchEntryBoard enabled />)
    fireEvent.click(screen.getByRole("button", { name: /展开联网搜索/ }))
    fireEvent.change(
      screen.getByPlaceholderText(/输入问题或粘贴网址/),
      { target: { value: "to-clear" } },
    )
    fireEvent.click(screen.getByRole("button", { name: /关闭并重置/ }))
    expect(mockClear).toHaveBeenCalledTimes(1)
    expect(
      (screen.getByPlaceholderText(/输入问题或粘贴网址/) as HTMLTextAreaElement)
        .value,
    ).toBe("")
  })
})
