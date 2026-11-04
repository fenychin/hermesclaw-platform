import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  breadcrumb?: { label: string; href?: string }[];
  children?: ReactNode;
  /** 返回链接：设置后左上角渲染返回箭头（与面包屑同行），适合子页面 */
  backHref?: string;
  /**
   * 布局模式：
   * - inline（默认）：操作区与标题/描述同行（右侧垂直居中），适合短描述页面
   * - stacked：操作区另起一行（标题/描述下方），适合长描述页面，避免与按钮挤在一行
   */
  layout?: "inline" | "stacked";
}

/**
 * 通用页头组件
 * —— 左侧：面包屑（可选）+ 大标题 + 可选描述；右侧：操作区（layout=stacked 时另起一行）；
 *    无底部边线，采用 mb-6 空白
 */
export function PageHeader({
  title,
  description,
  actions,
  breadcrumb,
  children,
  backHref,
  layout = "inline",
}: PageHeaderProps) {
  const stacked = layout === "stacked";
  return (
    <div
      className={cn(
        "mb-6",
        stacked ? "flex flex-col items-start gap-3" : "flex items-center justify-between"
      )}
    >
      {/* 左侧 */}
      <div className="flex items-start gap-2 min-w-0">
        {/* 返回箭头（backHref 时渲染，与面包屑/标题区顶部对齐） */}
        {backHref && (
          <Link
            href={backHref}
            aria-label="返回"
            title="返回"
            className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <ArrowLeft className="size-4" />
          </Link>
        )}
        <div className="flex flex-col min-w-0">
        {/* 面包屑 */}
        {breadcrumb && breadcrumb.length > 0 && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1 select-none">
            {breadcrumb.map((item, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                {idx > 0 && <span className="text-muted-foreground/50">/</span>}
                {item.href ? (
                  <Link href={item.href} className="hover:text-foreground transition-colors">
                    {item.label}
                  </Link>
                ) : (
                  <span>{item.label}</span>
                )}
              </div>
            ))}
          </div>
        )}
        {/* 标题与描述 */}
        <div className="flex items-center gap-2">
          <h1 className="text-foreground text-xl font-semibold tracking-tight">
            {title}
          </h1>
          {children}
        </div>
        {description && (
          <p className="text-muted-foreground text-sm mt-0.5">{description}</p>
        )}
        </div>
      </div>

      {/* 右侧（stacked 时位于标题/描述下方一行） */}
      {actions && (
        <div className={cn("flex items-center gap-2", stacked && "flex-wrap")}>{actions}</div>
      )}
    </div>
  );
}

