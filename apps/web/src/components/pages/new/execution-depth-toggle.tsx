"use client";

/**
 * MVP 执行深度切换——2 档 segmented control
 *
 * 收敛原则：
 * - 仅 2 档：standard（标准）| enhanced（增强：开启 L1/L2 浏览器引擎 + L3 接管）
 * - 与底层 SearchTaskEnvelope.depth="standard"|"deep" 对齐
 * - 父组件持 depth 状态，组件无内部状态
 */

import { cn } from "@/lib/utils"

export type SearchDepthMode = "standard" | "enhanced"

export interface ExecutionDepthToggleProps {
  value: SearchDepthMode
  onChange: (next: SearchDepthMode) => void
  disabled?: boolean
  /** 父组件可在 Card 顶部加说明文案 */
  description?: boolean
}

const OPTIONS: Array<{
  value: SearchDepthMode
  label: string
  hint: string
}> = [
  {
    value: "standard",
    label: "标准",
    hint: "L0 静态引擎，秒级返回",
  },
  {
    value: "enhanced",
    label: "增强",
    hint: "L1/L2 浏览器引擎 + L3 验证码接管",
  },
]

export function ExecutionDepthToggle({
  value,
  onChange,
  disabled = false,
  description = true,
}: ExecutionDepthToggleProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="radiogroup"
        aria-label="执行深度"
        className={cn(
          "inline-flex items-center rounded-full border border-border bg-muted/40 p-0.5",
          disabled && "opacity-60",
        )}
      >
        {OPTIONS.map((opt) => {
          const active = opt.value === value
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => onChange(opt.value)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                active
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
      {description && (
        <p className="text-[10px] leading-tight text-muted-foreground px-1">
          {OPTIONS.find((o) => o.value === value)?.hint}
        </p>
      )}
    </div>
  )
}
