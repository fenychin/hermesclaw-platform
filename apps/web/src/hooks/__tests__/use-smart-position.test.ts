// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useRef } from "react";
import { useSmartPosition } from "@/hooks/use-smart-position";

/**
 * [长期红线] v3.44.04-dev 回归保护
 *
 * 背景（2026-07-10 修复）：
 *   搜索 / + 菜单 / 模型选择器在底部 sticky 输入框工具栏被点击时，
 *   原代码 `setPosition({ top: rect.bottom + 4, left: rect.left })`
 *   硬编码向下展开，导致菜单被视口底部裁切，看不到完整选项。
 *
 * 修复：
 *   抽公共 hook `useSmartPosition` 智能方向调整。
 *   - 当 spaceBelow < estimatedMenuHeight + margin → 向上展开
 *   - 否则向下展开
 *   - 测量后用 ResizeObserver 微调 top
 *
 * 铁律（禁止放宽）：
 *   任意新的 fixed 定位弹层组件必须调用 useSmartPosition，
 *   禁止直接 `setPosition({ top: rect.bottom + 4, ... })` 硬编码。
 */

// 模拟一个按钮在视口底部
function setButtonRect(bottom: number, top = bottom - 30, left = 100) {
  const mockRect = {
    top,
    bottom,
    left,
    right: left + 40,
    width: 40,
    height: 30,
    x: left,
    y: top,
    toJSON() {
      return {};
    },
  } as DOMRect;

  const button = document.createElement("button");
  button.style.position = "fixed";
  button.style.left = `${left}px`;
  button.style.top = `${top}px`;
  button.style.width = "40px";
  button.style.height = "30px";
  document.body.appendChild(button);
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(mockRect);
  return button;
}

// 等待 useSmartPosition 内部的 requestAnimationFrame 完成
async function flushRecalc() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });
}

describe("[长期红线] useSmartPosition 智能方向（v3.44.04-dev）", () => {
  let originalInnerHeight: number;
  let originalInnerWidth: number;

  beforeEach(() => {
    originalInnerHeight = window.innerHeight;
    originalInnerWidth = window.innerWidth;
    // 默认视口 800 × 1280
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 800,
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1280,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("[红线] 按钮在视口顶部 + 下方有足够空间 → placement = 'down'", async () => {
    // 按钮顶部 200，底部 230，下方空间 800-230=570 > 80+8
    const button = setButtonRect(230, 200, 100);
    const anchorRef = { current: button };

    const { result } = renderHook(() => {
      const ref = useRef<HTMLElement | null>(anchorRef.current);
      return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
    });
    await flushRecalc();

    expect(result.current.placement).toBe("down");
    expect(result.current.isFlipped).toBe(false);
    expect(result.current.position?.top).toBe(234); // 230 + 4
  });

  it("[红线] 按钮在视口底部 + 下方空间不足 → 自动向上展开 placement = 'up'", async () => {
    // 按钮底部 780，顶部 750，下方空间 800-780=20 < 80+8
    // 上方空间 750 > 20 → 向上
    const button = setButtonRect(780, 750, 100);
    const anchorRef = { current: button };

    const { result } = renderHook(() => {
      const ref = useRef<HTMLElement | null>(anchorRef.current);
      return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
    });
    await flushRecalc();

    expect(result.current.placement).toBe("up");
    expect(result.current.isFlipped).toBe(true);
    // 向上 top = max(margin, anchor.top - estimatedHeight - 4)
    //         = max(8, 750 - 80 - 4) = 666
    expect(result.current.position?.top).toBe(666);
  });

  it("[红线] 按钮靠近视口顶 + 上方空间 < 下方空间 → 优先向下", async () => {
    // 按钮底部 100，下方空间 700 > 80+8；上方空间 70 < 80
    const button = setButtonRect(100, 70, 100);
    const anchorRef = { current: button };

    const { result } = renderHook(() => {
      const ref = useRef<HTMLElement | null>(anchorRef.current);
      return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
    });
    await flushRecalc();

    // 下方 800-100=700 > 80+8 → 向下
    expect(result.current.placement).toBe("down");
  });

  it("[红线] 按钮左边缘靠近视口左边 → left 不小于 margin", async () => {
    // 按钮 left = 0（紧贴左边）
    const button = setButtonRect(200, 170, 0);
    const anchorRef = { current: button };

    const { result } = renderHook(() => {
      const ref = useRef<HTMLElement | null>(anchorRef.current);
      return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
    });
    await flushRecalc();

    expect(result.current.position?.left).toBeGreaterThanOrEqual(8); // margin 默认
  });

  it("[红线] 提供 menuRef 后菜单挂载 → menuRef.current 不为 null", async () => {
    const button = setButtonRect(230, 200, 100);
    const anchorRef = { current: button };

    const { result } = renderHook(() => {
      const ref = useRef<HTMLElement | null>(anchorRef.current);
      return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
    });
    await flushRecalc();

    // 模拟菜单挂载
    const menu = document.createElement("div");
    document.body.appendChild(menu);
    act(() => {
      (result.current.menuRef as { current: HTMLDivElement | null }).current = menu;
    });
    expect(result.current.menuRef.current).toBe(menu);
  });

  it("[红线] ResizeObserver 不可用时（SSR / 老浏览器）不抛错", async () => {
    const originalRO = (window as { ResizeObserver?: unknown }).ResizeObserver;
    // 临时删除 ResizeObserver
    delete (window as { ResizeObserver?: unknown }).ResizeObserver;

    try {
      const button = setButtonRect(230, 200, 100);
      const anchorRef = { current: button };
      expect(() => {
        renderHook(() => {
          const ref = useRef<HTMLElement | null>(anchorRef.current);
          return useSmartPosition({ anchorRef: ref, estimatedHeight: 80 });
        });
      }).not.toThrow();
      await flushRecalc();
    } finally {
      (window as { ResizeObserver?: unknown }).ResizeObserver = originalRO;
    }
  });
});
