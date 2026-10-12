// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { act, cleanup, render } from "@testing-library/react"
import React from "react"

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    writable: true,
    configurable: true,
  })
})

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))

vi.mock("@/components/common/evidence-badges", () => ({
  useEventStreamStatus: () => ({ status: "idle", connected: false }),
}))

vi.mock("@/hooks/use-action-receipts", () => ({
  useActionReceipts: () => ({ data: undefined }),
}))

vi.mock("@/hooks/use-conversation-projection", () => ({
  useConversationProjection: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    isNotFound: true,
  }),
}))

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    createSkill: vi.fn(),
    createProject: vi.fn(),
    updateConversation: vi.fn(),
  },
}))

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn(), warning: vi.fn() },
}))

vi.mock("@/components/common/markdown-renderer", () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))

import { ConversationArea } from "../conversation-area"
import type { Message } from "@/hooks/useChat"

afterEach(cleanup)

function makeMessages(): Message[] {
  return [
    { id: "user-1", role: "user", content: "question", timestamp: new Date() },
    { id: "assistant-1", role: "assistant", content: "answer", timestamp: new Date() },
  ]
}

describe("ConversationArea streaming auto-scroll", () => {
  it("stops following output after the user scrolls up", () => {
    let scrollContainer: HTMLDivElement | null = null
    const scrollTo = vi.fn()

    const baseProps = {
      isStreaming: true,
      streamingContent: "",
      conversationId: "conv-1",
      onClearMessages: vi.fn(),
    }

    const view = render(
      <div
        data-testid="conversation-scroll"
        className="overflow-y-auto"
        style={{ overflowY: "auto", height: 500 }}
        ref={(node) => {
          if (!node) return
          Object.defineProperty(node, "scrollHeight", { value: 1200, configurable: true })
          Object.defineProperty(node, "clientHeight", { value: 500, configurable: true })
          Object.defineProperty(node, "scrollTop", { value: 0, configurable: true })
          node.scrollTo = scrollTo as unknown as HTMLDivElement["scrollTo"]
          scrollContainer = node
        }}
      >
        <ConversationArea {...baseProps} messages={makeMessages()} />
      </div>,
    )

    expect(scrollTo).toHaveBeenCalled()

    const container = scrollContainer as unknown as HTMLDivElement
    Object.defineProperty(container, "scrollTop", { value: 100, configurable: true })
    act(() => {
      container.dispatchEvent(new Event("scroll", { bubbles: true }))
    })

    Object.defineProperty(container, "scrollTop", { value: 20, configurable: true })
    act(() => {
      container.dispatchEvent(new Event("scroll", { bubbles: true }))
    })

    scrollTo.mockClear()
    view.rerender(
      <div
        data-testid="conversation-scroll"
        className="overflow-y-auto"
        style={{ overflowY: "auto", height: 500 }}
        ref={(node) => {
          if (!node) return
          Object.defineProperty(node, "scrollHeight", { value: 1200, configurable: true })
          Object.defineProperty(node, "clientHeight", { value: 500, configurable: true })
          Object.defineProperty(node, "scrollTop", { value: 20, configurable: true })
          node.scrollTo = scrollTo as unknown as HTMLDivElement["scrollTo"]
          scrollContainer = node
        }}
      >
        <ConversationArea {...baseProps} streamingContent="new chunk" messages={makeMessages()} />
      </div>,
    )

    expect(scrollTo).not.toHaveBeenCalled()
    expect(view.getByText("回到最新")).toBeInTheDocument()
  })
})
