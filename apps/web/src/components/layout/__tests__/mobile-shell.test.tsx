import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MobileShell } from "@/components/layout/mobile-shell";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspace/chat",
}));

vi.mock("@/hooks/use-mobile-checkin", () => ({
  useMobileCheckin: () => undefined,
}));

describe("MobileShell", () => {
  it("渲染 5 个主导航 Tab", () => {
    render(
      <MobileShell>
        <div>内容</div>
      </MobileShell>,
    );

    expect(screen.getByText("对话")).toBeInTheDocument();
    expect(screen.getByText("最近")).toBeInTheDocument();
    expect(screen.getByText("项目")).toBeInTheDocument();
    expect(screen.getByText("大脑")).toBeInTheDocument();
    expect(screen.getByText("设置")).toBeInTheDocument();
    expect(screen.getByText("内容")).toBeInTheDocument();
  });

  it("当前路径对应 Tab 为激活态", () => {
    render(
      <MobileShell>
        <div>内容</div>
      </MobileShell>,
    );

    const chatLink = screen.getByText("对话").closest("a");
    expect(chatLink).toHaveAttribute("aria-current", "page");
  });
});
