/**
 * AnswerCardSkeleton — 回答卡片骨架屏
 *
 * 流式加载或恢复中显示。
 */
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

export interface AnswerCardSkeletonProps {
  className?: string
}

export function AnswerCardSkeleton({ className }: AnswerCardSkeletonProps) {
  return (
    <div
      className={cn("space-y-4 rounded-lg border border-border p-4", className)}
      aria-label="回答加载中"
      aria-live="polite"
    >
      <div className="flex items-center gap-2">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-5 w-16" />
      </div>
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <div className="space-y-2 pt-2">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <div className="flex gap-2 pt-2">
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-24" />
      </div>
    </div>
  )
}
