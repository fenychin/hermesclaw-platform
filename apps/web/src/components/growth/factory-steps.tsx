"use client";

/**
 * FactorySteps —— 内容工厂向导模式 Step 组件族（阶段 3.1 / 3.2）
 *
 * 三步向导：① 选题（意图 + 参考链接）→ ② 素材与授权（上传 + 配置）→ ③ 确认生产。
 * FactoryWizardBar 支持步骤回退：已到达过的步骤（step ≤ maxReached）可点击返回，
 * 未到达的步骤禁用（防止跳步绕过授权声明等合规校验）。
 *
 * Vercel 风格对齐（v3.1）：
 *  —— 步骤指示器用单色 active 态（bg-secondary），不再用品牌紫底色
 *  —— 卡片圆角统一 rounded-lg（12px），边框 border-border 全透明度
 *  —— 按钮统一用 Button 组件，不再用原生 <button> + 手写样式
 *  —— 去除 bg-brand/10 等 tint，用 border + bg 层次替代
 */

import type { ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export const FACTORY_WIZARD_STEPS = [
  { id: 1, key: "topic", title: "选题", desc: "目标与参考" },
  { id: 2, key: "assets", title: "素材与授权", desc: "上传素材 · 声明授权 · 配置" },
  { id: 3, key: "confirm", title: "确认生产", desc: "总览与启动" },
] as const;

export type FactoryWizardStepId = (typeof FACTORY_WIZARD_STEPS)[number]["id"];

/** 步骤可达性：只允许回退与停留在已到达的步骤（不可向前跳步） */
export function isStepReachable(step: FactoryWizardStepId, maxReached: FactoryWizardStepId): boolean {
  return step <= maxReached;
}

export function FactoryWizardBar({
  current,
  maxReached,
  onSelect,
}: {
  current: FactoryWizardStepId;
  maxReached: FactoryWizardStepId;
  onSelect: (step: FactoryWizardStepId) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      {FACTORY_WIZARD_STEPS.map((s, i) => {
        const done = s.id < current;
        const active = s.id === current;
        const reachable = isStepReachable(s.id, maxReached);
        return (
          <div key={s.key} className="flex items-center gap-1.5">
            {i > 0 && <div className={cn("h-px w-6", s.id <= current ? "bg-foreground" : "bg-border")} />}
            <button
              type="button"
              disabled={!reachable}
              onClick={() => reachable && onSelect(s.id)}
              title={reachable ? (done ? `回退到步骤 ${s.id}：${s.title}` : undefined) : "需按顺序完成前置步骤"}
              className={cn(
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                active && "border-border bg-secondary font-medium text-secondary-foreground",
                !active && reachable && "border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                !reachable && "cursor-not-allowed border-border text-muted-foreground/50",
              )}
            >
              <span
                className={cn(
                  "flex size-4 items-center justify-center rounded-full text-[10px]",
                  done ? "bg-primary text-primary-foreground" : active ? "border border-foreground text-foreground" : "border border-border text-muted-foreground",
                )}
              >
                {done ? <Check className="size-3" /> : s.id}
              </span>
              {s.title}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** 步骤内容卡片：标题 + 说明 + 内容区 */
export function StepSection({
  step,
  title,
  desc,
  children,
}: {
  step: number;
  title: string;
  desc?: string;
  children: ReactNode;
}) {
  return (
    <div className="px-4 py-4">
      <div className="mb-3 flex items-baseline gap-2">
        <span className="font-mono text-xs text-muted-foreground">步骤 {step}/3</span>
        <span className="text-sm font-medium">{title}</span>
        {desc && <span className="text-xs text-muted-foreground">· {desc}</span>}
      </div>
      {children}
    </div>
  );
}

/** 步骤操作行：上一步（回退） / 中间扩展插槽 / 下一步或开始 */
export function StepActions({
  onPrev,
  onNext,
  nextLabel = "下一步",
  nextDisabled,
  nextHint,
  isFinal = false,
  children,
}: {
  onPrev?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  nextHint?: string;
  isFinal?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 border-t border-border px-4 py-3">
      {onPrev && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onPrev}
        >
          <ChevronLeft className="size-3.5" /> 上一步
        </Button>
      )}
      {children}
      {onNext && (
        <Button
          type="button"
          size="sm"
          onClick={onNext}
          disabled={nextDisabled}
          title={nextHint}
          className="ml-auto"
        >
          {isFinal ? <Play className="size-3.5" /> : null}
          {nextLabel}
          {!isFinal && <ChevronRight className="size-3.5" />}
        </Button>
      )}
    </div>
  );
}
