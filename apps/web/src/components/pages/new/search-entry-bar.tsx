"use client";

/**
 * MVP 联网搜索入口条——替代现有 CommandBox 内的 search-popover 入口
 *
 * 收敛原则（CLAUDE.md §11）：
 * - 仅 4 件事：输入框 + Globe 模式开关 + Live Browser 按钮 + 深度切换入口
 * - 上层组件管理"搜索激活态"，本组件只负责输入态 + send 事件
 * - 不主动起 dispatch，由父组件接 onSubmit 后通过 useSearchRun 派发
 */

import { useState } from "react"
import { cn } from "@/lib/utils"
import { Globe, ArrowUp, Square, X } from "lucide-react"

export interface SearchEntryBarProps {
  value: string
  onChange: (next: string) => void
  onSubmit: (query: string) => void
  onCancel?: () => void
  /** 是否处于运行态（dispatched/running/handoff_required） */
  running?: boolean
  /** 外层可点击 Live Browser 按钮时的回调 */
  onToggleLiveBrowser?: () => void
  /** 禁用状态（父组件禁用时使用） */
  disabled?: boolean
  /** 占位文案 */
  placeholder?: string
}

export function SearchEntryBar({
  value,
  onChange,
  onSubmit,
  onCancel,
  running = false,
  onToggleLiveBrowser,
  disabled = false,
  placeholder = "输入问题或粘贴网址，按 Enter 联网搜索...",
}: SearchEntryBarProps) {
  const [isFocused, setIsFocused] = useState(false)

  function handleSend() {
    const trimmed = value.trim()
    if (!trimmed || running || disabled) return
    onSubmit(trimmed)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  function handleClear() {
    onChange("")
  }

  return (
    <div
      data-state={running ? "running" : "idle"}
      className={cn(
        "w-full rounded-2xl border border-border bg-card transition-shadow",
        isFocused && "shadow-[0_0_0_3px_var(--ring)] border-primary/40",
        running && "border-primary/30 bg-primary/5",
      )}
    >
      <div className="flex flex-col">
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          placeholder={placeholder}
          disabled={disabled || running}
          rows={2}
          className={cn(
            "w-full resize-none bg-transparent px-4 pt-3 pb-2",
            "text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/70",
            "focus:outline-none",
            "disabled:opacity-60",
          )}
        />
        <div className="flex items-center gap-1.5 px-3 pb-2 pt-1">
          <span
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-full",
              running
                ? "bg-primary text-primary-foreground"
                : "bg-primary/10 text-primary",
            )}
            title={running ? "搜索执行中" : "联网搜索模式"}
          >
            <Globe className="size-3.5" />
          </span>
          <span className="text-xs text-muted-foreground px-1">联网搜索</span>
          <div className="flex-1" />
          {value.length > 0 && !running && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="清空输入"
              className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <X className="size-3.5" />
            </button>
          )}
          {onToggleLiveBrowser && (
            <button
              type="button"
              onClick={onToggleLiveBrowser}
              disabled={disabled}
              aria-label="切换 Live Browser 接管"
              className={cn(
                "flex h-7 items-center gap-1 rounded-full px-3 text-xs",
                "border border-border hover:bg-muted",
                "disabled:opacity-60",
              )}
            >
              <Globe className="size-3" />
              实时浏览器
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={onCancel}
              aria-label="停止搜索"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-danger text-danger-foreground hover:bg-danger/90"
            >
              <Square className="size-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSend}
              disabled={!value.trim() || disabled}
              aria-label="开始搜索"
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-full",
                value.trim() && !disabled
                  ? "bg-primary text-primary-foreground hover:bg-primary/90"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
