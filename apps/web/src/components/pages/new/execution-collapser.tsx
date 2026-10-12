"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  ChevronDown,
  CheckCircle2,
  Loader2,
  XCircle,
  Circle,
  Terminal,
} from "lucide-react";

export interface ExecutionStep {
  id: string;
  label: string;
  status: "pending" | "running" | "completed" | "error";
  detail?: string;
}

export interface ExecutionCollapserProps {
  /** 执行标题 */
  title?: string;
  /** 执行状态摘要 */
  summary?: string;
  /** 执行步骤 */
  steps?: ExecutionStep[];
  /** 是否默认展开 */
  defaultOpen?: boolean;
  /** 额外类名 */
  className?: string;
}

/** 单步骤图标 */
function StepIcon({ status }: { status: ExecutionStep["status"] }) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="size-3.5 text-success shrink-0" />;
    case "running":
      return <Loader2 className="size-3.5 text-primary shrink-0 animate-spin" />;
    case "error":
      return <XCircle className="size-3.5 text-danger shrink-0" />;
    case "pending":
    default:
      return <Circle className="size-3.5 text-hint shrink-0" />;
  }
}

/**
 * 执行态折叠组件
 * —— 默认只展示执行摘要，点击后展开查看详细步骤。
 * —— 符合「会话即交付」原则：结果优先，过程可折叠。
 */
export function ExecutionCollapser({
  title = "执行详情",
  summary,
  steps = [],
  defaultOpen = false,
  className,
}: ExecutionCollapserProps) {
  const [open, setOpen] = useState(defaultOpen);

  if (steps.length === 0 && !summary) return null;

  return (
    <div
      className={cn(
        "rounded-lg border border-border bg-muted/30 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex w-full items-center justify-between gap-3 px-3 py-2 text-left",
          "hover:bg-muted/50 transition-colors",
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="size-3.5 text-muted-foreground shrink-0" />
          <span className="text-xs font-medium text-foreground truncate">
            {title}
          </span>
          {summary && (
            <span className="text-xs text-muted-foreground truncate">
              · {summary}
            </span>
          )}
        </div>
        <ChevronDown
          className={cn(
            "size-3.5 text-muted-foreground shrink-0 transition-transform duration-200",
            open && "rotate-180",
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="px-3 pb-3 pt-1">
              <div className="space-y-1.5">
                {steps.map((step, idx) => (
                  <div
                    key={step.id || idx}
                    className="flex items-start gap-2 text-xs"
                  >
                    <StepIcon status={step.status} />
                    <div className="flex flex-col min-w-0">
                      <span className="text-foreground font-medium leading-tight">
                        {step.label}
                      </span>
                      {step.detail && (
                        <span className="text-muted-foreground text-[11px] leading-tight mt-0.5">
                          {step.detail}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
