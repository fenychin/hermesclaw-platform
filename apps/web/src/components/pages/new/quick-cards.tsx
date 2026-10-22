"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { LucideIcon } from "lucide-react";
import {
  Search,
  Mail,
  FileText,
  UserSearch,
  Workflow,
} from "lucide-react";

const iconMap: Record<string, LucideIcon> = {
  "request-grading": Search,
  "dev-letter": Mail,
  "quote-gen": FileText,
  "customer-profile": UserSearch,
};

const colorMap: Record<string, string> = {
  "request-grading": "text-brand-blue",
  "dev-letter": "text-primary",
  "quote-gen": "text-success",
  "customer-profile": "text-warning",
};

/** 卡片入场动画延迟（逐行错开） */
const STAGGER_DELAY = 0.04;

interface QuickAction {
  id: string;
  label: string;
  prompt?: string;
  systemPrompt?: string;
}

interface QuickCardsProps {
  actions?: QuickAction[];
  loading?: boolean;
  onSelect?: (prompt: string, systemPrompt?: string) => void;
  onWorkflowSelect?: (cardKey: string) => void;
}

/** 默认任务级快捷卡片（4 项核心通用业务任务） */
const DEFAULT_ACTIONS: QuickAction[] = [
  { id: "request-grading", label: "分析需求", prompt: "", systemPrompt: "" },
  { id: "dev-letter", label: "生成开发信", prompt: "", systemPrompt: "" },
  { id: "quote-gen", label: "生成方案单", prompt: "", systemPrompt: "" },
  { id: "customer-profile", label: "客户画像", prompt: "", systemPrompt: "" },
];

export function QuickCards({ actions, loading, onSelect, onWorkflowSelect }: QuickCardsProps) {
  const cards = actions ?? DEFAULT_ACTIONS;
  if (loading) {
    return (
      <div className="flex flex-wrap items-center justify-center gap-2 mx-auto w-fit max-w-2xl">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="flex flex-row items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-card border border-border"
          >
            <Skeleton className="size-3.5 rounded-full shrink-0" />
            <Skeleton className="h-3 w-14" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 mx-auto w-fit max-w-2xl">
      {cards.map((card, i) => {
        const Icon = iconMap[card.id] || Workflow;
        const colorClass = colorMap[card.id] || "text-muted-foreground";

        const handleClick = () => {
          if (onWorkflowSelect) {
            onWorkflowSelect(card.id);
          } else if (onSelect) {
            onSelect(card.prompt || "", card.systemPrompt);
          }
        };

        return (
          <motion.button
            key={card.id}
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.2,
              delay: 0.05 + i * STAGGER_DELAY,
              ease: "easeOut",
            }}
            onClick={handleClick}
            className={cn(
              "inline-flex flex-row items-center gap-1.5 px-2.5 py-1.5 rounded-lg whitespace-nowrap",
              "bg-card border border-border",
              "cursor-pointer",
              "hover:bg-accent hover:border-muted-foreground/20",
              "transition-colors",
            )}
          >
            {/* 图标 */}
            <Icon className={cn("size-3.5 shrink-0", colorClass)} />

            {/* 标题 */}
            <span className="text-foreground text-xs font-medium leading-tight">
              {card.label}
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}
