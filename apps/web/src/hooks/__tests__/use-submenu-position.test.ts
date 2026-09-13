// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { computeSubmenuPlacement } from "@/hooks/use-submenu-position";

/**
 * [v3.44.06-dev 回归保护]
 *
 * 背景（2026-08-29 修复）：
 *   一级菜单（`+` 主菜单）已通过 useSmartPosition 在视口底部时向上展开，
 *   但二级子菜单（连接器 / 外部技能 / 浏览器）仍硬编码 `top: rect.top - 4`
 *   向下展开，导致子菜单底部被窗口边缘或 chat 对话框遮挡。
 *
 * 修复：
 *   抽出 `computeSubmenuPlacement` 工具函数 + `useSubmenuPosition` hook：
 *   - 默认向下展开（top = parentRect.top - 4）
 *   - 下方空间 < 子菜单高度 + margin 且上方更大 → 向上展开
 *     （top = parentRect.bottom - submenuHeight + 4）
 *   - 返回 isFlipped 用于动画方向调整
 *
 * 铁律（禁止放宽）：
 *   任意从父项右侧展开的二级子菜单必须调用 useSubmenuPosition，
 *   禁止直接 `setSubmenuPos({ top: rect.top - 4, ... })` 硬编码向下展开。
 */

// 统一视口高度（避免 jsdom 默认 768 与测试预期不一致）
const VIEWPORT_HEIGHT = 800;

function makeRect(top: number, bottom: number, left = 100, width = 40): DOMRect {
  return {
    top,
    bottom,
    left,
    right: left + width,
    width,
    height: bottom - top,
    x: left,
    y: top,
    toJSON() {
      return {};
    },
  } as DOMRect;
}

describe("[v3.44.06-dev] computeSubmenuPlacement 智能方向", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: VIEWPORT_HEIGHT,
    });
  });
  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 768,
    });
  });

  it("父项在视口顶部 + 下方有充足空间 → 默认向下展开 isFlipped = false", () => {
    // 父项 100~130，子菜单 400 高 → 下方空间 800-130=670 充足
    const parent = makeRect(100, 130);
    const placement = computeSubmenuPlacement(parent, 400, 8);
    // 向下 top = parent.top - 4 = 96；不超 viewport-400-8=392，所以 top=96
    expect(placement.isFlipped).toBe(false);
    expect(placement.top).toBe(96);
  });

  it("父项在视口底部 + 下方空间不足 → 向上展开 isFlipped = true", () => {
    // 父项 750~780，子菜单 400 高 → 下方空间 800-780=20 < 408；上方 750 > 20
    const parent = makeRect(750, 780);
    const placement = computeSubmenuPlacement(parent, 400, 8);
    // 向上 top = max(8, parent.bottom - 400 + 4) = max(8, 384) = 384
    expect(placement.isFlipped).toBe(true);
    expect(placement.top).toBe(384);
  });

  it("父项在视口顶部 + 上方空间小 + 下方有空间 → 仍然向下（不要被倒置逻辑误判）", () => {
    // 父项 0~30，子菜单 100 高 → 下方空间 800-30=770 充足
    const parent = makeRect(0, 30);
    const placement = computeSubmenuPlacement(parent, 100, 8);
    // 下方 770 > 100+8 → 向下
    expect(placement.isFlipped).toBe(false);
    // top = min(viewport - submenu - margin, parent.top - 4) = min(692, -4) = -4
    // （保留与 use-smart-position 同样的设计：parent.top 越界时不强行裁切）
    expect(placement.top).toBe(-4);
  });

  it("子菜单高度恰好等于下方空间时 → 仍然向下（边界条件）", () => {
    // 父项 200~230，下方空间 800-230=570；子菜单 562；margin 8 → 562+8=570 等于
    const parent = makeRect(200, 230);
    const placement = computeSubmenuPlacement(parent, 562, 8);
    // 570 < 570 不成立（应该 flipped only when 严格 <）
    // 实际上代码是 spaceBelow < submenuHeight + margin, 570 < 570 = false → 向下
    expect(placement.isFlipped).toBe(false);
  });

  it("父项居中 + 上方空间 ≥ 下方空间 → 不翻转", () => {
    // 父项 380~410，下方空间 800-410=390；上方 380；上方 380 < 下方 390 → 向下
    const parent = makeRect(380, 410);
    const placement = computeSubmenuPlacement(parent, 400, 8);
    expect(placement.isFlipped).toBe(false);
  });

  it("父项居中 + 下方空间 < 子菜单高度 + margin + 上方更大 → 向上翻转", () => {
    // 父项 600~630，下方空间 800-630=170 < 400+8=408；上方 600 > 170
    const parent = makeRect(600, 630);
    const placement = computeSubmenuPlacement(parent, 400, 8);
    expect(placement.isFlipped).toBe(true);
    // 向上 top = max(8, 630 - 400 + 4) = max(8, 234) = 234
    expect(placement.top).toBe(234);
  });

  it("父项在视口极底部 + 向上展开也溢出 → 仍然按向上计算并受 margin 兜底", () => {
    // 父项 790~800（贴底），子菜单 400 → 下方 0；向上 top = max(8, 800-400+4)=max(8,404)=404
    // 即便父项已贴底，向上展开后子菜单顶部仍在 404
    const parent = makeRect(790, 800);
    const placement = computeSubmenuPlacement(parent, 400, 8);
    expect(placement.isFlipped).toBe(true);
    expect(placement.top).toBe(404);
  });
});
