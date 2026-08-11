"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, Search, Lock, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { SELECTABLE_MODELS, type SelectableModel, type ModelProvider } from "@/config/models";
import { useSmartPosition } from "@/hooks/use-smart-position";

/** 模型菜单预估高度：取与 max-h-[85vh] 对齐的兜底值（典型桌面视口 900px × 85% ≈ 765），避免 useSmartPosition 因内容过长误判"上方空间不足"而翻转 */
const ESTIMATED_MENU_HEIGHT = 800;

interface ModelSelectorInlineProps {
  value: string; // model ID (e.g. "deepseek-v4-pro")
  onChange: (modelId: string) => void;
  disabled?: boolean;
}

/** Provider 显示顺序（图1 自上而下） */
const PROVIDER_ORDER: ModelProvider[] = [
  "anthropic",
  "google",
  "openai",
  "zai",
  "moonshot",
  "deepseek",
  "minimax",
];

const PROVIDER_LABELS: Record<ModelProvider, string> = {
  anthropic: "Anthropic",
  google: "Google",
  openai: "OpenAI",
  zai: "Z.AI",
  moonshot: "Moonshot",
  deepseek: "DeepSeek",
  minimax: "Minimax",
};

/** 按搜索词过滤模型（命中 version / label / feature） */
function matchesQuery(model: SelectableModel, q: string): boolean {
  if (!q) return true;
  const haystack = `${model.label} ${model.version} ${model.feature}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((part) => part && haystack.includes(part));
}

export function ModelSelectorInline({ value, onChange, disabled }: ModelSelectorInlineProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const btnRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { position, menuRef, isFlipped } = useSmartPosition({
    anchorRef: btnRef,
    estimatedHeight: ESTIMATED_MENU_HEIGHT,
  });

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        menuRef.current && !menuRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, menuRef]);

  // 打开时聚焦搜索框；关闭时清空 query
  useEffect(() => {
    if (open) {
      // 等下一帧让 menu 挂载完
      requestAnimationFrame(() => searchRef.current?.focus());
    } else {
      setQuery("");
    }
  }, [open]);

  const current = SELECTABLE_MODELS.find((m) => m.id === value) ?? SELECTABLE_MODELS[0];

  // 按 Provider 分组，并按 PROVIDER_ORDER 排序
  const groups = useMemo(() => {
    const acc = new Map<ModelProvider, SelectableModel[]>();
    for (const m of SELECTABLE_MODELS) {
      if (!matchesQuery(m, query)) continue;
      const list = acc.get(m.provider) ?? [];
      list.push(m);
      acc.set(m.provider, list);
    }
    return PROVIDER_ORDER
      .map((p) => ({ provider: p, models: acc.get(p) ?? [] }))
      .filter((g) => g.models.length > 0);
  }, [query]);

  const totalMatches = useMemo(
    () => groups.reduce((sum, g) => sum + g.models.length, 0),
    [groups],
  );

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors",
          "text-muted-foreground hover:text-foreground hover:bg-accent",
          disabled && "opacity-50 cursor-not-allowed",
        )}
        title={`${current.label} ${current.version} — ${current.feature}`}
      >
        <span className={cn("size-1.5 rounded-full", current.color)} />
        <span>{current.label}</span>
        <span className="text-hint text-[10px] hidden sm:inline">{current.version}</span>
        <ChevronDown
          className={cn("size-3 text-hint transition-transform duration-200", open && "rotate-180")}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            initial={{ opacity: 0, y: isFlipped ? 6 : -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: isFlipped ? 6 : -6, scale: 0.96 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
            style={{
              position: "fixed",
              top: position?.top ?? -9999,
              left: position?.left ?? -9999,
              visibility: position ? "visible" : "hidden",
              // 暴露给内部 maxHeight 计算，物理避免「最底分组被裁」
              ["--menu-top" as string]: `${position?.top ?? 0}px`,
            }}
            className="z-50 w-52 max-h-[85vh] bg-popover border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col"
          >
            {/* 标题栏 */}
            <div className="px-3 pt-2.5 pb-1.5">
              <p className="text-foreground text-xs font-semibold">选择模型</p>
              <p className="text-hint text-[10px] mt-0.5">
                按用途挑选适合当前任务的模型
              </p>
            </div>

            {/* 搜索框 */}
            <div className="px-2 pb-2">
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3 text-hint pointer-events-none" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索模型或用途"
                  className={cn(
                    "w-full pl-7 pr-2 py-1.5 text-xs rounded-md",
                    "bg-muted/50 border border-border/50",
                    "placeholder:text-hint focus:outline-none focus:border-primary/50",
                  )}
                />
              </div>
            </div>

            {/* 模型列表 — 限制最大高度，超出可垂直滚动 */}
            <div
              className={cn(
                "border-t border-border/40 overflow-y-auto overscroll-contain",
                "max-h-[60vh] min-h-[180px] flex-1",
              )}
            >
              {groups.length === 0 ? (
                <p className="text-hint text-xs text-center py-6">
                  没有匹配的模型
                </p>
              ) : (
                groups.map(({ provider, models }) => (
                  <div key={provider} className="py-0.5">
                    <p className="text-hint text-[9px] font-semibold px-3 pt-1 pb-0.5 uppercase tracking-wider">
                      {PROVIDER_LABELS[provider]}
                    </p>
                    {models.map((m) => {
                      const selected = m.id === value;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={!m.available}
                          onClick={() => {
                            if (!m.available) return;
                            onChange(m.id);
                            setOpen(false);
                          }}
                          className={cn(
                            "w-full flex items-start gap-2.5 px-3 py-1.5 text-left transition-colors",
                            selected ? "bg-accent" : "hover:bg-accent",
                            !m.available && "opacity-50 cursor-not-allowed",
                          )}
                          title={m.feature}
                        >
                          <span
                            className={cn(
                              "size-2 rounded-full shrink-0 mt-1",
                              m.color,
                            )}
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="text-foreground text-xs font-medium truncate">
                                {m.label} {m.version}
                              </p>
                              {m.badge === "new" && (
                                <span className="inline-flex items-center gap-0.5 px-1 py-px rounded text-[8px] font-bold uppercase bg-primary/10 text-primary">
                                  <Sparkles className="size-2" /> New
                                </span>
                              )}
                              {m.badge === "locked" && (
                                <Lock className="size-2.5 text-hint shrink-0" />
                              )}
                              {selected && (
                                <span className="ml-auto text-success text-[9px]">✓ 当前</span>
                              )}
                            </div>
                            <p className="text-hint text-[10px] mt-px leading-tight line-clamp-1">
                              {m.feature}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* 底部计数 */}
            <div className="px-3 py-1.5 border-t border-border/40 bg-muted/30">
              <p className="text-hint text-[10px]">
                共 {totalMatches} 个模型 · 当前 {current.label} {current.version}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}