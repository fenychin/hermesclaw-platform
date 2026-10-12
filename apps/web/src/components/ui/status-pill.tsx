import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * StatusPill —— 统一的状态指示胶囊
 * 替代各页面散乱的状态 badge 实现，对齐 Vercel table pill 风格：
 * color-mix 实色底 + 同色文字 + 圆角胶囊
 */
const statusPillVariants = cva(
  "inline-flex items-center gap-1 h-5 w-fit px-2 rounded-full text-[11px] font-semibold whitespace-nowrap border",
  {
    variants: {
      variant: {
        default:
          "bg-primary/15 text-primary border-primary/20",
        brand:
          "bg-brand/15 text-brand border-brand/20",
        success:
          "bg-success/15 text-success border-success/20",
        warning:
          "bg-warning/15 text-warning border-warning/20",
        destructive:
          "bg-destructive/15 text-destructive border-destructive/20",
        info:
          "bg-chart-2/15 text-chart-2 border-chart-2/20",
        muted:
          "bg-muted text-muted-foreground border-border",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

function StatusPill({
  className,
  variant,
  children,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof statusPillVariants>) {
  return (
    <span
      data-slot="status-pill"
      className={cn(statusPillVariants({ variant }), className)}
      {...props}
    >
      {children}
    </span>
  )
}

export { StatusPill, statusPillVariants }
