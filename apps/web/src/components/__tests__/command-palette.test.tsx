import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CommandPalette, CommandPaletteTrigger } from "@/components/command-palette";
import { useUiStore } from "@/stores/ui-store";
import { useChatTopicsStore } from "@/stores/chat-topics-store";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/",
}));

describe("CommandPalette", () => {
  beforeEach(() => {
    useUiStore.setState({ commandPaletteOpen: false });
    pushMock.mockClear();
  });

  it("Trigger 渲染命令入口与快捷键提示", () => {
    render(<CommandPaletteTrigger />);

    expect(screen.getByText("命令")).toBeInTheDocument();
    expect(screen.getByText("⌘K")).toBeInTheDocument();
  });

  it("Trigger 折叠态仅渲染图标", () => {
    render(<CommandPaletteTrigger collapsed />);

    expect(screen.queryByText("命令")).not.toBeInTheDocument();
    expect(screen.getByLabelText("打开命令面板 (⌘K)")).toBeInTheDocument();
  });

  it("打开后渲染命令列表与搜索框", () => {
    useUiStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette />);

    expect(screen.getByPlaceholderText("输入命令或跳转目标…")).toBeInTheDocument();
    expect(screen.getByText("新对话")).toBeInTheDocument();
    expect(screen.getByText("行业舆情")).toBeInTheDocument();
  });

  it("搜索过滤命令", () => {
    useUiStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette />);

    const input = screen.getByPlaceholderText("输入命令或跳转目标…");
    fireEvent.change(input, { target: { value: "设置" } });

    expect(screen.getByText("设置")).toBeInTheDocument();
    expect(screen.queryByText("新对话")).not.toBeInTheDocument();
  });

  it("点击【新对话】重置为全新话题并跳转，且关闭面板", () => {
    useUiStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette />);

    fireEvent.click(screen.getByText("新对话"));

    expect(pushMock).toHaveBeenCalledWith("/workspace/chat");
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    // 2026-11-13 单视图重置语义：新对话入口必须重置为全新话题
    expect(useChatTopicsStore.getState().topics).toHaveLength(1);
  });
});
