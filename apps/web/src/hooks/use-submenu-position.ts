"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 子菜单智能方向（v3.44.06-dev 修复）
 *
 * 背景（2026-08-29 修复）：
 *   一级菜单（`+` 主菜单）已通过 `useSmartPosition` 在视口底部时向上展开。
 *   但二级子菜单（连接器 / 外部技能 / 浏览器）仍硬编码 `setSubmenuPos({ top: rect.top - 4 })`，
 *   即"从父项顶部向下展开"，当父项位于视口底部附近时，子菜单底部会被窗口边缘
 *   或 chat 对话框遮挡（例如外部技能市场管理入口看不到完整）。
 *
 * 解决方案：
 *   复用 useSmartPosition 思路：子菜单从父项右侧展开（left: rect.right + 4），
 *   垂直方向根据视口空间自适应：
 *   - 默认向下展开（top = parentRect.top - 4）
 *   - 下方空间 < 子菜单高度 + margin 且上方空间更大 → 向上展开
 *     （top = parentRect.bottom - submenuHeight + 4，bottom 对齐父项底部）
 *
 * 用法：
 *   const { position, isFlipped } = useSubmenuPosition({
 *     anchorRef: connectorsItemRef, // 父级菜单项 ref
 *     submenuRef,                   // 子菜单 DOM ref
 *     open: submenuOpen,
 *     estimatedHeight: 400,
 *   });
 *   <div
 *     ref={submenuRef}
 *     style={{ position: "fixed", top: position?.top, left: position?.left }}
 *   />
 */

export interface SubmenuPlacement {
  /** 视口坐标系下的 top 坐标 */
  top: number;
  /** 视口坐标系下的 left 坐标 */
  left: number;
  /** 是否向上展开（动画方向调整用） */
  isFlipped: boolean;
}

export interface UseSubmenuPositionOptions {
  /** 父级菜单项的 ref（getBoundingClientRect 锚点） */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** 子菜单 DOM ref（用于 ResizeObserver 测量实际高度） */
  submenuRef: React.RefObject<HTMLDivElement | null>;
  /** 子菜单是否展开；关闭时返回 null */
  open: boolean;
  /** 子菜单未挂载/未测量时的预估高度，默认 400 */
  estimatedHeight?: number;
  /** 视口边界安全距离，默认 8px */
  margin?: number;
}

/**
 * 计算子菜单的放置位置（向上 / 向下二选一）
 */
export function computeSubmenuPlacement(
  parentRect: DOMRect,
  submenuHeight: number,
  margin: number = 8,
): { top: number; isFlipped: boolean } {
  const viewportHeight = window.innerHeight;
  const spaceBelow = viewportHeight - parentRect.bottom;
  const spaceAbove = parentRect.top;
  // 决策：下方够放就用下方（更自然）；下方不够且上方更大时向上
  const shouldFlipUp =
    spaceBelow < submenuHeight + margin && spaceAbove > spaceBelow;
  if (shouldFlipUp) {
    // 向上展开：子菜单 bottom 对齐父项 bottom（-4 微偏移）
    return {
      top: Math.max(margin, parentRect.bottom - submenuHeight + 4),
      isFlipped: true,
    };
  }
  // 向下展开：子菜单 top 对齐父项 top（-4 微偏移）；避免越过视口底部
  return {
    top: Math.min(
      viewportHeight - submenuHeight - margin,
      parentRect.top - 4,
    ),
    isFlipped: false,
  };
}

export function useSubmenuPosition(
  options: UseSubmenuPositionOptions,
): SubmenuPlacement | null {
  const {
    anchorRef,
    submenuRef,
    open,
    estimatedHeight = 400,
    margin = 8,
  } = options;
  const [position, setPosition] = useState<SubmenuPlacement | null>(null);
  const estimatedHeightRef = useRef(estimatedHeight);
  estimatedHeightRef.current = estimatedHeight;

  useEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const update = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      // 优先使用实测高度；未挂载时用预估
      const measured = submenuRef.current?.getBoundingClientRect().height;
      const submenuHeight = measured || estimatedHeightRef.current;
      const placement = computeSubmenuPlacement(rect, submenuHeight, margin);
      setPosition({ top: placement.top, left: rect.right + 4, isFlipped: placement.isFlipped });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);

    // ResizeObserver 监听子菜单内容变化（异步加载后高度变化），
    // 重新测量并翻转判断
    let ro: ResizeObserver | null = null;
    if (submenuRef.current && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => update());
      ro.observe(submenuRef.current);
    }

    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, [open, anchorRef, submenuRef, margin]);

  return position;
}
