"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

// 避免 SSR 报错，document / window 在服务端不存在
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * 智能方向控制：fixed 定位弹层在视口边界附近的反向展开。
 *
 * 触发场景（v3.44.04-dev 修复）：
 *   搜索 / + 菜单 / 模型选择器在底部 sticky 输入框工具栏被点击时，
 *   若 `anchor.bottom + 4 + menuHeight > viewportHeight`，
 *   菜单向下展开会被视口底部裁切，看不到完整选项。
 *
 * 解决方案：
 *   - 调用方提供 `estimatedHeight`（菜单预估高度，避免鸡生蛋）
 *   - 调用方提供 `menuRef`（可选，渲染后用 ResizeObserver 测量实际高度微调 top）
 *   - 自动选择向下 / 向上方向，优先保留视觉上"接近按钮"的自然感
 *   - 监听 scroll / resize 事件，确保滚动 / 窗口尺寸变化后位置同步
 *
 * 用法：
 *   const { position, menuRef } = useSmartPosition({
 *     anchorRef: buttonRef,
 *     estimatedHeight: 200,
 *     margin: 8, // 距视口边界的最小安全距离
 *   });
 *   <div
 *     ref={menuRef}
 *     style={{
 *       position: "fixed",
 *       top: position?.top ?? -9999,
 *       left: position?.left ?? -9999,
 *     }}
 *   />
 */

export type SmartPlacement = "down" | "up";

export interface UseSmartPositionOptions {
  /** 触发按钮的 ref（getBoundingClientRect 锚点） */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** 菜单预估高度（必填，作为方向决策依据） */
  estimatedHeight: number;
  /** 距视口边界的最小安全距离，默认 8px */
  margin?: number;
  /** 重新计算触发条件：默认 scroll / resize / window 切屏 */
  recalcOnScroll?: boolean;
}

export interface UseSmartPositionResult {
  /** 菜单位置；null 表示未测量完成（建议先隐藏避免跳动） */
  position: { top: number; left: number } | null;
  /** 当前方向 */
  placement: SmartPlacement;
  /** 菜单 DOM ref：挂到菜单 root，启用 ResizeObserver 微调 top */
  menuRef: React.RefObject<HTMLDivElement | null>;
  /** 是否处于向上展开状态（用于动画 origin / 箭头方向调整） */
  isFlipped: boolean;
}

function computePlacement(
  anchor: DOMRect,
  estimatedMenuHeight: number,
  margin: number,
): { placement: SmartPlacement; top: number; left: number } {
  const viewportHeight = window.innerHeight;
  const viewportWidth = window.innerWidth;
  const spaceBelow = viewportHeight - anchor.bottom;
  const spaceAbove = anchor.top;
  // 决策：下方够放就用下方（更自然，符合用户对下拉菜单的预期）
  const shouldFlipUp =
    spaceBelow < estimatedMenuHeight + margin && spaceAbove > spaceBelow;
  const left = Math.max(
    margin,
    Math.min(anchor.left, viewportWidth - anchor.width - margin),
  );
  if (shouldFlipUp) {
    return {
      placement: "up",
      top: Math.max(margin, anchor.top - estimatedMenuHeight - 4),
      left,
    };
  }
  return {
    placement: "down",
    top: Math.min(viewportHeight - estimatedMenuHeight - margin, anchor.bottom + 4),
    left,
  };
}

export function useSmartPosition(
  options: UseSmartPositionOptions,
): UseSmartPositionResult {
  const {
    anchorRef,
    estimatedHeight,
    margin = 8,
    recalcOnScroll = true,
  } = options;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(
    null,
  );
  const [placement, setPlacement] = useState<SmartPlacement>("down");
  // 防止 update 期间 setState 触发无限循环
  const scheduledRef = useRef(false);

  const recalc = () => {
    if (scheduledRef.current) return;
    scheduledRef.current = true;
    requestAnimationFrame(() => {
      scheduledRef.current = false;
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const next = computePlacement(rect, estimatedHeight, margin);
      setPosition((prev) => {
        if (
          prev &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.left - next.left) < 0.5
        ) {
          return prev;
        }
        return { top: next.top, left: next.left };
      });
      setPlacement(next.placement);
    });
  };

  useIsomorphicLayoutEffect(() => {
    recalc();
    if (!recalcOnScroll) return;
    window.addEventListener("scroll", recalc, true);
    window.addEventListener("resize", recalc);
    return () => {
      window.removeEventListener("scroll", recalc, true);
      window.removeEventListener("resize", recalc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estimatedHeight, margin]);

  // 渲染后用 ResizeObserver 测量实际高度微调 top
  useEffect(() => {
    const menu = menuRef.current;
    if (!menu || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const el = anchorRef.current;
      const m = menuRef.current;
      if (!el || !m) return;
      const anchorRect = el.getBoundingClientRect();
      const measuredHeight = m.getBoundingClientRect().height;
      const next = computePlacement(anchorRect, measuredHeight, margin);
      setPosition({ top: next.top, left: next.left });
      setPlacement(next.placement);
    });
    ro.observe(menu);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [margin]);

  return {
    position,
    placement,
    menuRef,
    isFlipped: placement === "up",
  };
}
