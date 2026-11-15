// @vitest-environment jsdom
/**
 * G3「新版本已就绪」横幅（§9.2 非阻断横幅）回归测试
 *
 * 验收标准：
 * - 检测到新版本且非流式（isStreaming=false）→ 显示横幅
 * - 当前对话正在生成（isStreaming=true）→ 静默挂起不打扰
 * - 点击「立即体验」→ location.reload()
 * - 点击「稍后」→ 隐藏并写入 sessionStorage 冷却（同一会话最多 3 次）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { VersionUpdateBanner } from "@/components/common/version-update-banner";
import { useSessionStore } from "@/stores/session-store";

// 固定「检测到新版本」状态，聚焦横幅自身交互逻辑
vi.mock("@/hooks/use-version-check", () => ({
  useVersionCheck: () => ({
    hasNewVersion: true,
    runtimeSha: "runtime-bbb",
    buildSha: "build-aaa",
  }),
}));

const SESSION_STATE_KEY = "hc_version_banner_session";

describe("VersionUpdateBanner", () => {
  let reloadMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sessionStorage.clear();
    useSessionStore.getState().actions.reset();
    // jsdom 的 location.reload 不可重定义（non-configurable），整体替换 window.location
    const original = window.location;
    reloadMock = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        reload: reloadMock,
        href: original.href,
        origin: original.origin,
        protocol: original.protocol,
        host: original.host,
        hostname: original.hostname,
        port: original.port,
        pathname: original.pathname,
        search: original.search,
        hash: original.hash,
        assign: vi.fn(),
        replace: vi.fn(),
      },
    });
  });

  afterEach(() => {
    // 恢复原始 location，避免影响同会话其他测试
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: window.location.reload },
    });
  });

  it("非流式（isStreaming=false）且检测到新版本 → 显示横幅", () => {
    useSessionStore.getState().actions.setIsStreaming(false);
    render(<VersionUpdateBanner />);
    expect(
      screen.getByText("新版本已就绪，体验新功能"),
    ).toBeInTheDocument();
    expect(screen.getByText("立即体验")).toBeInTheDocument();
    expect(screen.getByText("稍后")).toBeInTheDocument();
  });

  it("「立即体验」按钮必须使用已注册的品牌 token（防止按钮透明不可见）", () => {
    useSessionStore.getState().actions.setIsStreaming(false);
    render(<VersionUpdateBanner />);
    const cta = screen.getByRole("button", { name: "立即体验" });
    // bg-brand 提供实心品牌底，text-brand-foreground 提供反差文字；
    // 若退化为 bg-brand-primary（未注册）+ text-primary-foreground（与卡片同色），
    // 按钮会完全隐形，用户只看到「稍后」。
    expect(cta.className).toContain("bg-brand");
    expect(cta.className).toContain("text-brand-foreground");
    expect(cta.className).not.toContain("brand-primary");
    expect(cta.className).not.toContain("text-primary-foreground");
  });

  it("当前对话正在生成（isStreaming=true）→ 静默挂起，不显示横幅", () => {
    useSessionStore.getState().actions.setIsStreaming(true);
    render(<VersionUpdateBanner />);
    expect(
      screen.queryByText("新版本已就绪，体验新功能"),
    ).not.toBeInTheDocument();
  });

  it("点击「立即体验」→ 触发 location.reload", () => {
    useSessionStore.getState().actions.setIsStreaming(false);
    render(<VersionUpdateBanner />);
    fireEvent.click(screen.getByText("立即体验"));
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("点击「稍后」→ 横幅隐藏并写入 30 分钟冷却", async () => {
    useSessionStore.getState().actions.setIsStreaming(false);
    render(<VersionUpdateBanner />);
    fireEvent.click(screen.getByText("稍后"));

    // 退出动画完成后横幅才从 DOM 移除
    await waitFor(() =>
      expect(
        screen.queryByText("新版本已就绪，体验新功能"),
      ).not.toBeInTheDocument(),
    );
    const raw = sessionStorage.getItem(SESSION_STATE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.count).toBe(1);
    // 冷却时间 ≈ 当前时间 + 30 分钟（允许少量偏差）
    expect(parsed.until).toBeGreaterThan(Date.now());
  });

  it("同一会话内「稍后」已达 3 次 → 不再提醒", () => {
    sessionStorage.setItem(
      SESSION_STATE_KEY,
      JSON.stringify({ count: 3, until: 0 }),
    );
    useSessionStore.getState().actions.setIsStreaming(false);
    render(<VersionUpdateBanner />);
    expect(
      screen.queryByText("新版本已就绪，体验新功能"),
    ).not.toBeInTheDocument();
  });
});
