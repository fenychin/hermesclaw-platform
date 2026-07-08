import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { KeyboardShortcuts } from "@/components/layout/keyboard-shortcuts";
import { useUiStore } from "@/stores/ui-store";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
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

  it("⌘N 跳转新对话", () => {
    render(<KeyboardShortcuts />);
    const prevented = fireKeyDown("n", { metaKey: true });

    expect(prevented).toBe(true);
    expect(pushMock).toHaveBeenCalledWith("/workspace/chat");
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
