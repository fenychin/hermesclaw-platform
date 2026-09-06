/**
 * DeepResearchLiveCard —— 深度研究实时过程卡片
 *
 * 替代旧「转圈 + 假阶段轮播」：基于 useDeepResearchStream 的 live 状态，
 * 实时展示：运行计时、当前阶段(规划/检索/综合)、子问题进度、命中的参考来源、取消。
 * 让用户全程看到真实搜索/思考过程，避免长时间等待误以为卡死。
 *
 * data-testid:
 *  - deep-research-live-card
 *  - deep-research-elapsed
 *  - deep-research-phase
 *  - deep-research-source-list
 *  - deep-research-subquery
 *  - deep-research-cancel
 */

"use client";

import { Loader2, Telescope, X, ExternalLink, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { DeepResearchLiveState } from "@/hooks/use-deep-research-stream";

export interface DeepResearchLiveCardProps {
  live: DeepResearchLiveState;
  onCancel?: () => void;
}

const PHASES: Array<{ key: DeepResearchLiveState["phase"]; label: string }> = [
  { key: "planner", label: "拆解问题" },
  { key: "execution", label: "多路检索" },
  { key: "aggregator", label: "综合报告" },
];

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, 40);
  }
}

export function DeepResearchLiveCard({ live, onCancel }: DeepResearchLiveCardProps) {
  const active = live.status === "running" || live.status === "synth";
  const isError = live.status === "error";
  const isCancelled = live.status === "cancelled";
  const isDone = live.status === "done";

  const subQueryTotal = live.subQueryTotal;
  const subQueryProgress =
    subQueryTotal !== null
      ? `${Math.min(live.subQueryDone, subQueryTotal)}/${subQueryTotal} 个子问题`
      : null;
  const subQueryPct =
    subQueryTotal && subQueryTotal > 0
      ? Math.min(100, Math.round((live.subQueryDone / subQueryTotal) * 100))
      : 0;

  return (
    <div
      className="my-2 w-full overflow-hidden rounded-lg border border-border bg-card"
      data-testid="deep-research-live-card"
    >
      {/* 头部：标题 + 计时 + 取消 */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
          <Loader2
            className={cn("size-8 text-primary", active && "animate-spin")}
            data-testid="deep-research-spinner"
          />
          <Telescope className="absolute size-4 text-primary/70" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground">深度研究进行中</span>
            {active && (
              <span className="inline-flex h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground" data-testid="deep-research-elapsed">
            {isError
              ? "深度研究执行失败"
              : isCancelled
                ? "已取消"
                : isDone
                  ? "已完成"
                  : `已运行 ${formatElapsed(live.elapsedMs)}`}
          </p>
        </div>
        {active && onCancel && (
          <Button
            size="sm"
            variant="outline"
            data-testid="deep-research-cancel"
            onClick={onCancel}
            title="停止深度研究"
          >
            <X className="size-3.5" />
            停止
          </Button>
        )}
      </div>

      {isError ? (
        <div className="flex items-start gap-2 px-3 py-3 text-xs text-danger" data-testid="deep-research-error">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{live.error || "深度研究执行失败，请稍后重试。"}</span>
        </div>
      ) : isCancelled ? (
        <div className="px-3 py-3 text-xs text-muted-foreground">本次深度研究已停止，未生成报告。</div>
      ) : (
        <>
          {/* 阶段指示器（静态结构，JS 无关） */}
          <div className="px-3 pt-2.5">
            <div className="flex items-center gap-1.5">
              {PHASES.map((p, i) => {
                const activeIdx = PHASES.findIndex((x) => x.key === live.phase);
                const state = i < activeIdx ? "done" : i === activeIdx ? "active" : "pending";
                const isLast = i === PHASES.length - 1;
                return (
                  <div key={p.key} className={cn("flex items-center gap-1.5", !isLast && "flex-1")}>
                    <span
                      data-testid={`deep-research-phase-${p.key}`}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition-colors",
                        state === "active" && "bg-primary/10 text-primary",
                        state === "done" && "bg-primary/10 text-primary/80",
                        state === "pending" && "bg-muted text-muted-foreground",
                      )}
                    >
                      {state === "done" ? "✓" : p.key === "planner" ? "①" : p.key === "execution" ? "②" : "③"}
                      <span>{p.label}</span>
                    </span>
                    {!isLast && <span className="h-px flex-1 bg-border" aria-hidden="true" />}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 子问题进度 */}
          {subQueryProgress && active && (
            <div className="px-3 pt-2.5" data-testid="deep-research-subquery">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{subQueryProgress}</span>
                <span>{subQueryPct}%</span>
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{ width: `${subQueryPct}%` }}
                />
              </div>
            </div>
          )}

          {/* 实时来源 */}
          {live.sources.length > 0 && (
            <div className="px-3 py-2.5">
              <p className="mb-1 text-[11px] text-muted-foreground" data-testid="deep-research-source-list">
                已发现 {live.sources.length} 个参考来源
              </p>
              <ul className="space-y-1">
                {live.sources.slice(-8).map((s) => (
                  <li key={s.url} className="flex min-w-0 items-center gap-1.5 text-xs">
                    <ExternalLink className="size-3 shrink-0 text-primary" aria-hidden="true" />
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-primary underline underline-offset-2"
                    >
                      {s.title || s.url}
                    </a>
                    {s.title && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">{hostOf(s.url)}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 综合阶段提示 */}
          {live.phase === "aggregator" && (
            <div className="px-3 pb-2.5 text-xs text-muted-foreground" data-testid="deep-research-synth">
              正在综合分析全部来源，生成完整报告…
            </div>
          )}
        </>
      )}
      <div className="h-1" />
    </div>
  );
}

export default DeepResearchLiveCard;