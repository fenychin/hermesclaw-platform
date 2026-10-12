"use client";

/**
 * Resizable 组件 —— 基于 react-resizable-panels v4 的 shadcn 风格薄封装
 *
 * v4 API 变化：
 * - PanelGroup → Group
 * - PanelResizeHandle → Separator
 * - 无 autoSaveId，需手动用 defaultLayout + onLayoutChanged + localStorage 持久化
 * - defaultSize/minSize: number=像素, string=百分比
 *
 * 用法：
 *   <ResizablePanelGroup direction="horizontal" storageKey="my-layout">
 *     <ResizablePanel defaultSize="65" minSize="30">...</ResizablePanel>
 *     <ResizableHandle withHandle />
 *     <ResizablePanel defaultSize="35" minSize="20">...</ResizablePanel>
 *   </ResizablePanelGroup>
 */

import { GripVertical } from "lucide-react";
import {
  Group,
  Panel,
  Separator,
  type GroupProps,
  type PanelProps,
  type SeparatorProps,
  type Layout,
} from "react-resizable-panels";
import { cn } from "@/lib/utils";

/**
 * ResizablePanelGroup —— 容器
 *
 * storageKey 可选：传入后自动持久化 layout 到 localStorage。
 */
function ResizablePanelGroup({
  className,
  direction = "horizontal",
  storageKey,
  ...props
}: GroupProps & {
  className?: string;
  direction?: "horizontal" | "vertical";
  storageKey?: string;
}) {
  // 从 localStorage 读取持久化的 layout
  let savedLayout: Layout | undefined;
  if (storageKey && typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(`resizable-layout:${storageKey}`);
      if (raw) {
        savedLayout = JSON.parse(raw) as Layout;
      }
    } catch {
      // 忽略解析失败
    }
  }

  const handleLayoutChanged = (layout: Layout) => {
    if (storageKey && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(
          `resizable-layout:${storageKey}`,
          JSON.stringify(layout),
        );
      } catch {
        // 忽略写入失败
      }
    }
    props.onLayoutChanged?.(layout, { isUserInteraction: true });
  };

  return (
    <Group
      className={cn(
        "flex h-full w-full",
        direction === "vertical" && "flex-col",
        className,
      )}
      orientation={direction}
      defaultLayout={savedLayout}
      onLayoutChanged={handleLayoutChanged}
      {...props}
    />
  );
}

/**
 * ResizablePanel —— 单个面板
 *
 * defaultSize/minSize: string=百分比(如 "65"), number=像素(如 200)
 */
function ResizablePanel({
  className,
  ...props
}: PanelProps & { className?: string }) {
  return (
    <Panel
      className={cn("min-w-0 min-h-0", className)}
      {...props}
    />
  );
}

/**
 * ResizableHandle —— 拖动手柄
 *
 * withHandle=true 时在竖线中间显示一个小圆点（shadcn 风格）
 */
function ResizableHandle({
  withHandle,
  className,
  ...props
}: SeparatorProps & {
  withHandle?: boolean;
  className?: string;
}) {
  return (
    <Separator
      className={cn(
        "relative flex w-2 items-center justify-center bg-border/40",
        "hover:bg-primary/30 transition-colors shrink-0",
        className,
      )}
      {...props}
    >
      {withHandle && (
        <div className="z-10 flex h-8 w-3 items-center justify-center rounded-sm border bg-border">
          <GripVertical className="size-3 text-muted-foreground" />
        </div>
      )}
    </Separator>
  );
}

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
