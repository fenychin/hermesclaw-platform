"use client";

/**
 * SearchModeDropdown —— 图 1 形态的轻量下拉菜单
 *
 * UX 形态：
 * - 触发器（command-box 工具栏内）：`🔍 搜索 ▼`
 * - 点击触发器 → 紧贴其下方展开一份**单层列表**（4 个一级 mode）
 * - 点中某项 → onChange + 关闭
 * - 点击外部 / ESC → 关闭
 *
 * 三域边界（与旧版一致）：
 * - 模式选择只代表用户意图，不发起派发
 * - mode key 仍与 hermes-kernel 的 createSearchIntentRouter 的输入兼容
 *
 * 设计要点（CLAUDE.md §11.7 反模式 6）：
 * - 静态配置在模块顶层定义，避免每次渲染重建引用
 */

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Search,
  Telescope,
  Users,
  GraduationCap,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ============================================================================
// 静态配置（模块顶层）
// ============================================================================

// SEARCH-P2-#102：model_committee / step_by_step 临时隐藏（enabled: false）
//   后端 enum + event-contracts SearchFrontendPrimarySchema 保留不变
//   将来改 enabled: true 即可复活
const MODES: { key: string; label: string; icon: typeof Search; description: string; enabled?: boolean }[] = [
  { key: "search", label: "搜索", icon: Search, description: "实时联网检索" },
  { key: "deep_research", label: "深度研究", icon: Telescope, description: "多源交叉验证" },
  { key: "model_committee", label: "模型委员会", icon: Users, description: "多模型协作", premium: true, enabled: false },
  { key: "step_by_step", label: "逐步学习", icon: GraduationCap, description: "分步讲解", enabled: false },
];

// 渲染时用的可见 mode（默认启用）
const VISIBLE_MODES = MODES.filter((m) => m.enabled !== false);

// ============================================================================
// 契约类型
// ============================================================================

// SEARCH-P2-#100：primary 强化为 4 选 1 union，与 event-contracts SearchFrontendPrimarySchema 对齐
export interface SearchModeValue {
  primary: "search" | "deep_research" | "model_committee" | "step_by_step";
  depth: "quick" | "standard" | "deep";
  fine?: string;
}

interface SearchModeDropdownProps {
  value: SearchModeValue;
  onChange: (next: SearchModeValue) => void;
  onClose: () => void;
  /**
   * 锚定目标 ref（必填）：下拉使用 position: fixed 精准对齐触发器
   */
  anchorRef: React.RefObject<HTMLElement | null>;
}

// ============================================================================
// 主组件
// ============================================================================

/**
 * 简化版：组件始终渲染下拉（在 command-box 父级通过 AnimatePresence 控制显示）。
 * 点击外部 / ESC / 选中某项 → 触发 onClose 关闭。
 */
export function SearchModeDropdown({
  value,
  onChange,
  onClose,
  anchorRef,
}: SearchModeDropdownProps) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const update = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setPosition({ top: rect.bottom + 4, left: rect.left });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [anchorRef]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (listRef.current && !listRef.current.contains(e.target as Node)) {
        if (anchorRef.current && anchorRef.current.contains(e.target as Node)) return;
        onClose();
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [onClose, anchorRef]);

  const handleSelect = (key: string) => {
    // narrow freeform string（MODES 中的 key）到 union 类型，确保 onChange 收到合法字面量
    const primary: SearchModeValue["primary"] = (
      ["search", "deep_research", "model_committee", "step_by_step"] as const
    ).includes(key as SearchModeValue["primary"])
      ? (key as SearchModeValue["primary"])
      : "search";
    onChange({ ...value, primary, fine: undefined });
    onClose();
  };

  return (
    <motion.div
      ref={listRef}
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.12 }}
      style={{
        position: "fixed",
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
        visibility: position ? "visible" : "hidden",
      }}
      className={cn(
        "z-50",
        "min-w-50 rounded-lg border border-border shadow-xl",
        "bg-popover text-popover-foreground p-1",
      )}
      role="listbox"
      aria-label="联网搜索模式"
    >
      {VISIBLE_MODES.map((m) => {
        const Icon = m.icon;
        const active = value.primary === m.key;
        return (
          <button
            key={m.key}
            type="button"
            onClick={() => handleSelect(m.key)}
            data-testid={`mode-option-${m.key}`}
            className={cn(
              "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] transition-colors",
              active
                ? "bg-accent text-foreground"
                : "text-foreground/80 hover:bg-accent hover:text-foreground",
            )}
            role="option"
            aria-selected={active}
          >
            <Icon className="size-3.5 text-foreground/60 shrink-0" />
            <span className="flex-1 text-left">{m.label}</span>
            {active && <span className="text-primary text-[11px]">✓</span>}
            {m.premium && (
              <span className="text-[9px] font-semibold px-1 py-0.5 rounded bg-linear-to-r from-amber-500 to-pink-500 text-white">
                Max
              </span>
            )}
          </button>
        );
      })}
    </motion.div>
  );
}

// 暴露给 command-box 用的当前激活 mode meta（避免 command-box 重复配置图标）
export function getActiveSearchMode(primary: string) {
  return MODES.find((m) => m.key === primary) ?? MODES[0];
}
