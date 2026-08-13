/**
 * AnswerCopyButton — 回答复制按钮
 *
 * 仅复制可读内容，不复制内部 IDs、trace、governance JSON。
 * 复制不需要写业务审计。
 */
"use client"

import { Copy, Check } from "lucide-react"
import { useClipboard } from "@/hooks/use-clipboard"
import { cn } from "@/lib/utils"
import { toast } from "@/components/ui/sonner"

export interface AnswerCopyButtonProps {
  text: string
  className?: string
  label?: string
}

export function AnswerCopyButton({
  text,
  className,
  label = "复制回答",
}: AnswerCopyButtonProps) {
  const { copied, copy } = useClipboard(2000)

  const handleCopy = async () => {
    try {
      await copy(text)
      toast.success("已复制到剪贴板")
    } catch {
      toast.error("复制失败，请手动选择文本复制")
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        className,
      )}
      aria-label={label}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{copied ? "已复制" : "复制"}</span>
    </button>
  )
}
