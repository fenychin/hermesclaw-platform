"use client";

import { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { SELECTABLE_MODELS, type SelectableModel } from "@/config/models";

interface ModelSelectorInlineProps {
  value: string; // model ID (e.g. "deepseek-v4-pro")
  onChange: (modelId: string) => void;
  disabled?: boolean;
}

export function ModelSelectorInline({ value, onChange, disabled }: ModelSelectorInlineProps) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);

  // 锚点定位：position: fixed 绕过父级 overflow-hidden 裁切
  useEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const update = () => {
      const el = btnRef.current;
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
  }, [open]);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        dropdownRef.current && !dropdownRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const current = SELECTABLE_MODELS.find((m) => m.id === value) ?? SELECTABLE_MODELS[0];

  // 按 Provider 分组
  const groups = SELECTABLE_MODELS.reduce((acc, m) => {
    if (!acc[m.provider]) acc[m.provider] = [];
    acc[m.provider].push(m);
    return acc;
  }, {} as Record<string, SelectableModel[]>);

  const providerLabels: Record<string, string> = {
    anthropic: "Anthropic",
    deepseek: "DeepSeek",
  };

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex items-center gap-1 px-2 py-1 rounded-md text-xs transition-colors",
          "text-muted-foreground hover:text-foreground hover:bg-accent",
          disabled && "opacity-50 cursor-not-allowed",
        )}
        title={`${current.label} ${current.version}`}
      >
        <span>{current.label}</span>
        <span className="text-hint text-[10px] hidden sm:inline">{current.version}</span>
        <ChevronDown className={cn("size-3 text-hint transition-transform duration-200", open && "rotate-180")} />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            ref={dropdownRef}
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
            style={{
              position: "fixed",
              top: position?.top ?? -9999,
              left: position?.left ?? -9999,
              visibility: position ? "visible" : "hidden",
            }}
            className="z-50 w-56 bg-popover border border-border rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="py-1">
              <p className="text-hint text-[10px] font-bold px-3 py-1.5 uppercase tracking-wider">
                选择模型
              </p>
              {Object.entries(groups).map(([provider, models]) => (
                <div key={provider} className="mb-1 last:mb-0">
                  <p className="text-hint text-[9px] px-3 py-0.5 uppercase tracking-wider opacity-60 border-t border-border/20 pt-1.5 first:border-0 first:pt-0">
                    {providerLabels[provider] ?? provider}
                  </p>
                  {models.map((m) => (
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
                        "w-full flex items-center gap-3 px-3 py-2 text-left transition-colors",
                        m.id === value ? "bg-accent" : "hover:bg-accent",
                        !m.available && "opacity-40 cursor-not-allowed",
                      )}
                    >
                      <span className={cn("size-2.5 rounded-full shrink-0", m.color)} />
                      <div className="flex-1 min-w-0">
                        <p className="text-foreground text-sm font-medium flex items-center gap-2">
                          {m.version}
                          {m.id === value && (
                            <span className="text-success text-[9px] font-normal">✓ 当前</span>
                          )}
                        </p>
                      </div>
                      {!m.available && (
                        <span className="text-hint text-[9px] shrink-0">需 API Key</span>
                      )}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
