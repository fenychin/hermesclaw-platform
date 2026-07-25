import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Eyebrow —— Vercel 风格的卡片/分区小标签
 * mono 字体 + 大写 + 字距，用于卡片顶部分类标签、表头分组、metric 上方说明
 */
function Eyebrow({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="eyebrow"
      className={cn(
        "inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
        className,
      )}
      {...props}
    />
  )
}

export { Eyebrow }
