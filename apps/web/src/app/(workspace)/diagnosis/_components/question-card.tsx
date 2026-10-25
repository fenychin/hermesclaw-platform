"use client";

import { useState } from "react";
import { Check, ChevronDown, Lightbulb, ShieldAlert, MessageCircleQuestion, PenLine } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { AnswerValue, SurveyQuestion } from "@/lib/diagnosis/types";
import { t, tOmit } from "@/lib/compass/i18n/locale";
import type { CompassCountry } from "@orrix/agent-os/event-contracts";

interface QuestionCardProps {
  question: SurveyQuestion;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
  /** 现场补充说明（客户原话/现场数据/特殊约束，写入方案提升真实性与可落地性） */
  supplement?: string;
  onSupplementChange?: (text: string) => void;
  country: CompassCountry;
  index: number;
}

/**
 * 单道诊断题：大卡片 Touch-friendly 选择器 + 可折叠「金牌销售追问金句 & 抗拒点拆解」提词胶囊。
 * 提词胶囊带 data-sales-tip，打印/导出时通过 print:hidden 自动隐藏。
 */
export function QuestionCard({
  question,
  value,
  onChange,
  supplement,
  onSupplementChange,
  country,
  index,
}: QuestionCardProps) {
  const title = t(question.title, country);
  const subtitle = tOmit(question.subtitle ?? "", country);
  const loc = (text: string) => t(text, country);
  const locHint = (text: string) => tOmit(text, country);
  const [tipOpen, setTipOpen] = useState(false);
  const selectedValues = value == null ? [] : Array.isArray(value) ? value : [value];

  const toggleMulti = (optionValue: string) => {
    const next = selectedValues.includes(optionValue)
      ? selectedValues.filter((v) => v !== optionValue)
      : [...selectedValues, optionValue];
    onChange(next);
  };

  return (
    <div className="space-y-3" data-question-id={question.id}>
      {/* 题干 */}
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-card text-[11px] font-semibold tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold leading-relaxed text-foreground">
            {title}
            {question.kind === "multi" && (
              <span className="ml-2 rounded border border-brand/30 bg-brand/10 px-1.5 py-0.5 text-[10px] font-normal text-brand">
                可多选
              </span>
            )}
          </h4>
          {subtitle && (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>

      {/* 选项卡片 */}
      {question.kind === "single" ? (
        <div role="radiogroup" aria-label={question.title} className="grid gap-2 sm:grid-cols-2">
          {question.options.map((option) => {
            const selected = selectedValues.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChange(option.value)}
                className={cn(
                  "flex min-h-14 items-center justify-between gap-2 rounded-lg border px-4 py-3 text-left transition-colors",
                  selected
                    ? "border-brand bg-brand/5"
                    : "border-border bg-card hover:bg-accent/50",
                )}
              >
                <span className="min-w-0">
                  <span className={cn("block text-sm font-medium", selected ? "text-brand" : "text-foreground")}>
                    {loc(option.label)}
                  </span>
                  {locHint(option.hint ?? "") && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{locHint(option.hint ?? "")}</span>
                  )}
                </span>
                {selected && <Check className="size-4 shrink-0 text-brand" />}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {question.options.map((option) => {
            const selected = selectedValues.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="checkbox"
                aria-checked={selected}
                onClick={() => toggleMulti(option.value)}
                className={cn(
                  "flex min-h-14 items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors",
                  selected
                    ? "border-brand bg-brand/5"
                    : "border-border bg-card hover:bg-accent/50",
                )}
              >
                <span
                  className={cn(
                    "flex size-4.5 shrink-0 items-center justify-center rounded border",
                    selected ? "border-brand bg-brand text-brand-foreground" : "border-border",
                  )}
                >
                  {selected && <Check className="size-3" />}
                </span>
                <span className="min-w-0">
                  <span className={cn("block text-sm font-medium", selected ? "text-brand" : "text-foreground")}>
                    {loc(option.label)}
                  </span>
                  {locHint(option.hint ?? "") && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{locHint(option.hint ?? "")}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* ✍️ 现场补充输入（写入诊断载荷 supplements，方案将显式引用） */}
      {onSupplementChange && (
        <div className="space-y-1.5">
          <Textarea
            value={supplement ?? ""}
            maxLength={500}
            rows={2}
            placeholder={
              country === "us" || country === "uk"
                ? "Add on-site context (optional, ≤500 chars): customer quotes, real numbers, existing practice or constraints — quoted as Customer supplement in the plan"
                : undefined
            }
            onChange={(e) => onSupplementChange(e.target.value)}
            className="min-h-16 text-xs"
            aria-label={`${question.title} · 现场补充`}
          />
          <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <PenLine className="size-3 shrink-0" />
            补充内容将作为「客户补充」写入《90 天落地方案》{supplement ? ` · ${supplement.length}/500` : ""}
          </p>
        </div>
      )}

      {/* 💡 提词胶囊（导出/打印自动隐藏） */}
      <div data-sales-tip="true" className="print:hidden">
        <button
          type="button"
          onClick={() => setTipOpen((v) => !v)}
          aria-expanded={tipOpen}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors",
            tipOpen
              ? "border-warning/40 bg-warning/10 text-warning"
              : "border-border bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          <Lightbulb className="size-3.5" />
          金牌销售现场追问金句 &amp; 抗拒点拆解
          <ChevronDown className={cn("size-3.5 transition-transform", tipOpen && "rotate-180")} />
        </button>
        {tipOpen && (
          <div className="mt-2 space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs leading-relaxed">
            <p className="flex items-start gap-2">
              <MessageCircleQuestion className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>
                <span className="font-semibold text-foreground">现场金句：</span>
                <span className="text-foreground/90">{question.tip.ask}</span>
              </span>
            </p>
            <p className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-danger" />
              <span>
                <span className="font-semibold text-foreground">老板可能说：</span>
                <span className="text-foreground/90">{question.tip.objection}</span>
              </span>
            </p>
            <p className="flex items-start gap-2">
              <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-success" />
              <span>
                <span className="font-semibold text-foreground">拆解回应：</span>
                <span className="text-foreground/90">{question.tip.rebuttal}</span>
              </span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
