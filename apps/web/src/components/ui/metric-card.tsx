import * as React from "react"

import { cn } from "@/lib/utils"
import { Card } from "@/components/ui/card"
import { Eyebrow } from "@/components/ui/eyebrow"

/**
 * MetricCard —— Vercel 风格的标准数据指标卡
 * 结构：Eyebrow(分类) → Title(指标名) → Value(数值) → Support(说明) → Meta(元信息)
 * 用于 KPI 面板、仪表盘、监控卡片等数据展示场景
 */
function MetricCard({
  eyebrow,
  title,
  value,
  support,
  meta,
  children,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  /** 顶部分类标签（mono 大写） */
  eyebrow?: React.ReactNode
  /** 指标名称 */
  title?: React.ReactNode
  /** 主数值（大号粗体） */
  value?: React.ReactNode
  /** 数值下方说明文字 */
  support?: React.ReactNode
  /** 底部元信息（如更新时间） */
  meta?: React.ReactNode
}) {
  return (
    <Card className={cn("gap-2.5", className)} {...props}>
      {eyebrow ? <Eyebrow className="px-4 pt-1">{eyebrow}</Eyebrow> : null}
      {title ? (
        <div className="px-4 text-sm font-semibold text-card-foreground">
          {title}
        </div>
      ) : null}
      {value ? (
        <div className="px-4 text-2xl font-bold leading-tight tracking-tight text-foreground">
          {value}
        </div>
      ) : null}
      {support ? (
        <div className="px-4 text-sm text-muted-foreground">{support}</div>
      ) : null}
      {children ? <div className="px-4">{children}</div> : null}
      {meta ? (
        <div className="mt-auto border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {meta}
        </div>
      ) : null}
    </Card>
  )
}

export { MetricCard }
