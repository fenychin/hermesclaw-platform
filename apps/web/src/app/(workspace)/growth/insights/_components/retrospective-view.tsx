"use client";

/**
 * M5 三分离复盘分区渲染（注入 1：facts / inferences / hypotheses 硬 schema）
 * —— facts 事实 / inferences 推断 / hypotheses 假设视觉强分离，杜绝混写。
 */

export interface RetrospectiveFact {
  metric: string;
  statement: string;
  values: Record<string, number | null>;
  sampleSizes: Record<string, number>;
}

export interface RetrospectiveInference {
  statement: string;
  basis: string;
  confidence: "low" | "medium" | "high";
}

export interface RetrospectiveHypothesis {
  variable: string;
  statement: string;
  suggestedMetric: string;
}

export interface Retrospective {
  facts: RetrospectiveFact[];
  inferences: RetrospectiveInference[];
  hypotheses: RetrospectiveHypothesis[];
  method: string;
  generatedAt: string;
}

const CONFIDENCE_STYLES: Record<RetrospectiveInference["confidence"], string> = {
  high: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  medium: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  low: "border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400",
};

const CONFIDENCE_LABELS: Record<RetrospectiveInference["confidence"], string> = {
  high: "高置信",
  medium: "中置信",
  low: "低置信",
};

export function RetrospectiveView({ retrospective }: { retrospective: Retrospective }) {
  return (
    <div className="space-y-4">
      {/* facts：事实 */}
      <section className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-sky-600 dark:text-sky-400">
          事实（Facts）— 数据快照，不含判断
        </div>
        <ul className="space-y-2">
          {retrospective.facts.map((fact, i) => (
            <li key={i} className="text-xs">
              <div className="font-medium">{fact.statement}</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  指标 {fact.metric}
                </span>
                {Object.entries(fact.values).map(([variant, value]) => (
                  <span key={variant} className="rounded border border-border bg-card px-1.5 py-0.5">
                    {variant}: {value === null ? "—" : value}
                    <span className="ml-1 text-muted-foreground">
                      (n={fact.sampleSizes[variant] ?? 0})
                    </span>
                  </span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* inferences：推断 */}
      <section className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-violet-600 dark:text-violet-400">
          推断（Inferences）— 从事实得出，标注依据与置信度
        </div>
        <ul className="space-y-2">
          {retrospective.inferences.map((inference, i) => (
            <li key={i} className="text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${CONFIDENCE_STYLES[inference.confidence]}`}
                >
                  {CONFIDENCE_LABELS[inference.confidence]}
                </span>
                <span className="font-medium">{inference.statement}</span>
              </div>
              <div className="mt-1 text-muted-foreground">依据：{inference.basis}</div>
            </li>
          ))}
        </ul>
      </section>

      {/* hypotheses：假设 */}
      <section className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">
          假设（Hypotheses）— 下一轮可验证命题
        </div>
        <ul className="space-y-2">
          {retrospective.hypotheses.map((hypothesis, i) => (
            <li key={i} className="text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  变量 {hypothesis.variable}
                </span>
                <span className="font-medium">{hypothesis.statement}</span>
              </div>
              <div className="mt-1 text-muted-foreground">建议观测指标：{hypothesis.suggestedMetric}</div>
            </li>
          ))}
        </ul>
      </section>

      <div className="text-[10px] leading-relaxed text-muted-foreground">
        <div>判定方法：{retrospective.method}</div>
        <div>生成时间：{retrospective.generatedAt}</div>
      </div>
    </div>
  );
}
