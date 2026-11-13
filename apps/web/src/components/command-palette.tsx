"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import {
  MessageSquare,
  Clock,
  FolderKanban,
  Brain,
  Settings,
  Bell,
  Globe,
  GitBranch,
  Shield,
  PackageOpen,
  Search,
  Command,
} from "lucide-react";
import { motion } from "framer-motion";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useUiStore } from "@/stores/ui-store";
import { startNewChat } from "@/lib/start-new-chat";
import { cn } from "@/lib/utils";

interface CommandItem {
  id: string;
  label: string;
  group: string;
  href: string;
  icon: React.ElementType;
  shortcut?: string;
}

const COMMANDS: CommandItem[] = [
  {
    id: "new-chat",
    label: "新对话",
    group: "核心入口",
    href: "/workspace/chat",
    icon: MessageSquare,
    shortcut: "⌘N",
  },
  { id: "recent", label: "最近", group: "核心入口", href: "/recent", icon: Clock },
  { id: "projects", label: "项目", group: "核心入口", href: "/projects", icon: FolderKanban },
  { id: "brain", label: "智慧大脑", group: "核心入口", href: "/brain/memory", icon: Brain },
  { id: "settings", label: "设置", group: "核心入口", href: "/settings/profile", icon: Settings },

  { id: "approvals", label: "查看审批", group: "审批与事件", href: "/approvals", icon: Bell },

  { id: "intel", label: "行业舆情", group: "高级视图", href: "/industry-intelligence", icon: Globe },

  { id: "audit", label: "审计日志", group: "治理", href: "/settings/system?section=audit", icon: Shield },
  { id: "harness", label: "Harness 治理", group: "治理", href: "/settings/harness-governance", icon: GitBranch },
  { id: "packs", label: "行业包管理", group: "治理", href: "/industry-packs", icon: PackageOpen },
];

export function CommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COMMANDS;
    return COMMANDS.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        c.href.toLowerCase().includes(q),
    );
  }, [query]);

  const grouped = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of filtered) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  // 渲染高亮索引必须限制在列表范围内，避免过滤后越界
  const safeSelectedIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setSelectedIndex(0);
  }, [setOpen]);

  // 打开时聚焦输入框（不调用 setState）
  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  // 面板打开时监听 Escape 关闭；⌘K 由全局 KeyboardShortcuts 组件统一注册
  useEffect(() => {
    if (!open) return;
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [open, close]);

  // 点击面板外部关闭
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        close();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, close]);

  const run = useCallback(
    (item: CommandItem) => {
      close();
      // 【新对话】（2026-11-13 交互简化）：任何情况下都重置为全新对话，
      // 此前同页 pure push 为 no-op，与侧栏【新对话】零响应同源
      if (item.id === "new-chat") {
        startNewChat(router, pathname);
        return;
      }
      router.push(item.href);
    },
    [close, router, pathname],
  );

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setSelectedIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1 >= filtered.length ? 0 : i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => (i - 1 < 0 ? filtered.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = filtered[safeSelectedIndex];
      if (item) run(item);
    }
  };

  if (!open) return null;

  let globalIndex = 0;

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/60 pt-[18vh] backdrop-blur-sm">
      <motion.div
        ref={panelRef}
        initial={{ opacity: 0, y: -8, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -8, scale: 0.97 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.15, ease: "easeOut" as const }}
        role="dialog"
        aria-label="命令面板"
        className="w-full max-w-xl overflow-hidden rounded-lg border border-border bg-card shadow-lg"
      >
        {/* 搜索输入 */}
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Search className="size-4 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder="输入命令或跳转目标…"
            className="h-12 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <div className="hidden items-center gap-1 text-[10px] text-muted-foreground sm:flex">
            <kbd className="rounded border border-border px-1.5 py-0.5">ESC</kbd>
            <span>关闭</span>
          </div>
        </div>

        {/* 命令列表 */}
        <div className="max-h-[60vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-muted-foreground">
              <Command className="size-6 opacity-40" />
              <p className="text-xs">未找到匹配的命令</p>
            </div>
          ) : (
            grouped.map(([group, items]) => (
              <div key={group} className="mb-2">
    <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {group}
                </div>
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const Icon = item.icon;
                    const isSelected = globalIndex === safeSelectedIndex;
                    const currentIndex = globalIndex;
                    globalIndex += 1;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => run(item)}
                        onMouseEnter={() => setSelectedIndex(currentIndex)}
                        className={cn(
                          "flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                          isSelected
                            ? "bg-accent text-foreground"
                            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        <div className="flex items-center gap-2.5">
                          <Icon className="size-4 shrink-0" />
                          <span>{item.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {item.shortcut && (
                            <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-[10px] sm:inline-block">
                              {item.shortcut}
                            </kbd>
                          )}
                          <span className="text-[10px] opacity-60">{item.href}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* 底部提示 */}
        <div className="flex items-center justify-between border-t border-border px-4 py-2 text-[10px] text-muted-foreground">
          <span>
            <kbd className="rounded border border-border px-1 py-0.5">↑</kbd>{" "}
            <kbd className="rounded border border-border px-1 py-0.5">↓</kbd>{" "}
            选择 · <kbd className="rounded border border-border px-1 py-0.5">↵</kbd> 跳转
          </span>
          <span>{filtered.length} 个命令</span>
        </div>
      </motion.div>
    </div>
  );
}

/**
 * 全局命令面板触发按钮（用于 Sidebar / TopBar 等入口）
 */
export function CommandPaletteTrigger({
  className,
  collapsed = false,
}: {
  className?: string;
  collapsed?: boolean;
}) {
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className={cn(
        "flex items-center gap-2 rounded-lg text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
        collapsed ? "size-8 justify-center" : "h-8 px-2.5",
        className,
      )}
      aria-label="打开命令面板 (⌘K)"
      title="打开命令面板 (⌘K)"
    >
      <Command className="size-4 shrink-0" />
      {!collapsed && (
        <>
          <span>命令</span>
          <kbd className="ml-1 hidden rounded border border-border px-1 py-0.5 text-[10px] lg:inline-block">
            ⌘K
          </kbd>
        </>
      )}
    </button>
  );
}
