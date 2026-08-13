"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Folder, ChevronRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useProjectStore } from "@/stores/project-store";
import type { Project } from "@/types";

interface ProjectContextBreadcrumbProps {
  /** 当前激活的项目 ID（受控） */
  activeProjectId?: string | null;
  /** 项目变更回调 */
  onProjectChange?: (projectId: string | null) => void;
  /** 主题色（默认 primary） */
  variant?: "default" | "muted";
}

/**
 * 项目上下文面包屑
 * —— 输入框下边沿的项目引导：本地 >> 项目名称 >>
 * —— 默认显示「本地」+「选择文件夹（可选）」提示；
 *    点击后展开项目列表，选中后显示已选项目名称，点击 X 可清除恢复本地上下文。
 *
 * 3 步闭环原则：选项目是非强制操作；不选时输入内容仅落「本地」作用域。
 */
export function ProjectContextBreadcrumb({
  activeProjectId,
  onProjectChange,
  variant = "default",
}: ProjectContextBreadcrumbProps) {
  const projects = useProjectStore((s) => s.projects);
  const loadProjects = useProjectStore((s) => s.loadProjects);

  const [open, setOpen] = useState(false);

  // 首次挂载时加载项目列表（轻量，失败静默）
  useEffect(() => {
    if (projects.length === 0) {
      loadProjects().catch(() => {
        /* 静默失败：选择器仍可使用（仅显示空状态） */
      });
    }
  }, [projects.length, loadProjects]);

  // 选中的项目对象
  const activeProject: Project | undefined = activeProjectId
    ? projects.find((p) => p.id === activeProjectId)
    : undefined;

  const handleSelect = (id: string) => {
    onProjectChange?.(id);
    setOpen(false);
  };

  const handleClear = () => {
    onProjectChange?.(null);
    setOpen(false);
  };

  return (
    <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
      {/* 作用域：本地（固定入口，不可点击） */}
      <span
        className={cn(
          "inline-flex items-center gap-0.5 px-1.5 py-0 rounded-md font-medium",
          variant === "muted"
            ? "text-muted-foreground bg-muted/40"
            : "text-primary bg-primary/10"
        )}
      >
        <Folder className="size-2 shrink-0" />
        <span>本地</span>
      </span>

      <ChevronRight className="size-2.5 text-muted-foreground/60" />

      {/* 项目选择器（可点击；已选项目显示名称 + 清除按钮；未选显示占位提示） */}
      <div className="relative">
        {activeProject ? (
          <div
            className={cn(
              "inline-flex items-center gap-0.5 px-1.5 py-0 rounded-md",
              "bg-primary/15 text-primary font-medium border border-primary/30"
            )}
          >
            <span className="truncate max-w-[200px]">{activeProject.name}</span>
            <button
              type="button"
              onClick={handleClear}
              className="text-primary/70 hover:text-primary hover:bg-primary/20 rounded-sm p-0.5 transition-colors"
              title="清除项目上下文"
              aria-label="清除项目上下文"
            >
              <X className="size-2.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className={cn(
              "inline-flex items-center gap-0.5 px-1.5 py-0 rounded-md",
              "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted",
              "border border-dashed border-border transition-colors cursor-pointer"
            )}
            title="选择文件夹（可选）"
            aria-expanded={open}
            aria-haspopup="listbox"
          >
            <span>选择文件夹（可选）</span>
            <ChevronRight className="size-2.5 -rotate-90" />
          </button>
        )}

        {/* 项目下拉列表（与按钮同位置） */}
        <AnimatePresence>
          {open && !activeProject && (
            <motion.div
              initial={{ opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.12, ease: "easeOut" }}
              className="absolute left-0 bottom-full mb-2 w-64 max-h-72 overflow-y-auto bg-popover border border-border rounded-xl shadow-2xl z-50"
              role="listbox"
            >
              <div className="p-2 border-b border-border bg-muted/20 text-[10px] font-semibold text-foreground uppercase tracking-wider">
                选择项目空间
              </div>
              <div className="py-1">
                {projects.length === 0 ? (
                  <div className="text-xs text-muted-foreground p-3 text-center">
                    暂无可用项目
                  </div>
                ) : (
                  projects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelect(p.id)}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-accent transition-colors"
                      role="option"
                      aria-selected={false}
                    >
                      <Folder className="size-3.5 text-muted-foreground shrink-0" />
                      <div className="flex flex-col flex-1 min-w-0">
                        <span className="font-medium text-foreground truncate">{p.name}</span>
                        <span className="text-[10px] text-muted-foreground truncate">
                          {p.type} · {p.relatedClient || p.owner}
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <ChevronRight className="size-2.5 text-muted-foreground/60" />
    </div>
  );
}
