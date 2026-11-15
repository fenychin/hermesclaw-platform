"use client";

import { useEffect, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useUiStore } from "@/stores/ui-store";
import { startNewChat } from "@/lib/start-new-chat";

/**
 * 判断当前焦点是否在可编辑元素内。
 * 在输入框/文本域/富文本编辑器内时，不触发全局导航快捷键。
 */
function isEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable ||
    target.getAttribute("role") === "textbox" ||
    target.getAttribute("role") === "searchbox"
  );
}

/**
 * 全局键盘快捷键监听组件
 *
 * 注册快捷键：
 * - ⌘K / Ctrl+K：打开命令面板
 * - ⌘N / Ctrl+N：新对话（任何情况下重置为全新对话，并确保位于 /workspace/chat）
 * - ⌘, / Ctrl+,：账户设置（跳转 /settings/profile）
 * - ⌘B / Ctrl+B：切换侧边栏折叠（桌面端）
 *
 * 在可编辑元素内聚焦时，上述导航快捷键不会被触发，避免打断输入。
 */
export function KeyboardShortcuts() {
  const router = useRouter();
  const pathname = usePathname();
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const metaOrCtrl = e.metaKey || e.ctrlKey;
      if (!metaOrCtrl) return;

      // 命令面板已打开时，只处理 Esc（command-palette 内部处理）
      if (commandPaletteOpen) return;

      // 在输入框内不触发导航快捷键
      if (isEditingTarget(e.target)) return;

      switch (e.key.toLowerCase()) {
        case "k": {
          e.preventDefault();
          setCommandPaletteOpen(true);
          break;
        }
        case "n": {
          e.preventDefault();
          // 2026-11-13：任何情况下 ⌘N 都重置为全新对话（此前同页 pure push 是
          // no-op，「新对话点了没反应」的同源问题）
          startNewChat(router, pathname);
          break;
        }
        case ",": {
          e.preventDefault();
          router.push("/settings/profile");
          break;
        }
        case "b": {
          e.preventDefault();
          toggleSidebar();
          break;
        }
        default:
          break;
      }
    },
    [router, pathname, setCommandPaletteOpen, toggleSidebar, commandPaletteOpen],
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  return null;
}
