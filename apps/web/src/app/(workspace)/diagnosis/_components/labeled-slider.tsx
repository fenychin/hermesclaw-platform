"use client";

import { cn } from "@/lib/utils";

interface LabeledSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** 当前值展示格式（默认千分位数字） */
  format?: (value: number) => string;
  /** 两端刻度标注 [min, max] */
  marks?: [string, string];
  hint?: string;
  "aria-label"?: string;
}

/**
 * 带标签与实时数值的滑块 —— 沿用项目原生 input[type=range] + accent-brand 先例
 * （apps/web/src/components/pages/brain/memory-revision-panel.tsx）
 */
export function LabeledSlider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  marks,
  hint,
  "aria-label": ariaLabel,
}: LabeledSliderProps) {
  const display = format ? format(value) : value.toLocaleString("en-HK");
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-foreground">{label}</span>
        <span className="text-sm font-semibold tabular-nums text-brand">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={ariaLabel ?? label}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-accent accent-brand"
      />
      {marks && (
        <div className="flex justify-between text-[10px] text-hint select-none">
          <span>{marks[0]}</span>
          <span>{marks[1]}</span>
        </div>
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** 通用大卡片单选（Touch-friendly Card Selector） */
export function OptionCardGrid<T extends string>({
  options,
  value,
  onChange,
  columns = 2,
}: {
  options: { value: T; label: string; hint?: string }[];
  value: T | null;
  onChange: (value: T) => void;
  columns?: 2 | 3 | 4;
}) {
  return (
    <div
      role="radiogroup"
      className={cn(
        "grid gap-2",
        columns === 2 && "grid-cols-1 sm:grid-cols-2",
        columns === 3 && "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3",
        columns === 4 && "grid-cols-2 xl:grid-cols-4",
      )}
    >
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex min-h-16 flex-col items-start justify-center gap-1 rounded-lg border px-4 py-3 text-left transition-colors",
              selected
                ? "border-brand bg-brand/5 text-foreground"
                : "border-border bg-card text-foreground hover:bg-accent/50",
            )}
          >
            <span className={cn("text-sm font-medium", selected && "text-brand")}>
              {option.label}
            </span>
            {option.hint && <span className="text-xs text-muted-foreground">{option.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}
