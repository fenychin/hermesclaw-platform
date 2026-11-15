import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { KeyboardShortcuts } from "@/components/layout/keyboard-shortcuts";
import { useUiStore } from "@/stores/ui-store";
import { useChatTopicsStore } from "@/stores/chat-topics-store";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/",
}));

function fireKeyDown(key: string, options?: { metaKey?: boolean; ctrlKey?: boolean; target?: HTMLElement }) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    metaKey: options?.metaKey,
    ctrlKey: options?.ctrlKey,
  });
  act(() => {
    (options?.target ?? window).dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("KeyboardShortcuts", () => {
  beforeEach(() => {
    useUiStore.setState({ commandPaletteOpen: false });
    pushMock.mockClear();
  });

  it("⌘K 打开命令面板", () => {
    render(<KeyboardShortcuts />);
    const prevented = fireKeyDown("k", { metaKey: true });

    expect(prevented).toBe(true);
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
  });

  it("Ctrl+K 打开命令面板", () => {
    render(<KeyboardShortcuts />);
    const prevented = fireKeyDown("k", { ctrlKey: true });

    expect(prevented).toBe(true);
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
  });

  it("⌘N 新建全新对话（重置工作区 + 跳转 /workspace/chat）", () => {
    render(<KeyboardShortcuts />);
    const prevented = fireKeyDown("n", { metaKey: true });

    expect(prevented).toBe(true);
    expect(pushMock).toHaveBeenCalledWith("/workspace/chat");
    // 2026-11-13 单视图重置语义：⌘N 必须重置为全新话题（不再只是同页 push）
    const { topics } = useChatTopicsStore.getState();
    expect(topics).toHaveLength(1);
  });

  it("⌘, 跳转账户设置", () => {
    render(<KeyboardShortcuts />);
    const prevented = fireKeyDown(",", { metaKey: true });

    expect(prevented).toBe(true);
    expect(pushMock).toHaveBeenCalledWith("/settings/profile");
  });

  it("在输入框内聚焦时不触发导航快捷键", () => {
    render(<KeyboardShortcuts />);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    const prevented = fireKeyDown("k", { metaKey: true, target: input });

    expect(prevented).toBe(false);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);

    document.body.removeChild(input);
  });
});
