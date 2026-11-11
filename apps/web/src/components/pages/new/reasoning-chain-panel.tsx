"use client";

/**
 * ReasoningChainPanel — 推理过程 + 参考资料溯源面板
 *
 * HermesClaw V3 P0-M11：
 *   - 取代原 ReasoningTracePanel（"查看 AI 推理过程"区）
 *   - 上半部分：原 trace 分组（决策 / 记忆检索 / 执行 / 模型推理）
 *   - 下半部分：参考资料溯源（记忆 / 连接器 Receipt / 知识 / 文档 / 策略等）
 *   - 数据来源：
 *       ① SSE 实时推送的 msgTrace
 *       ② /api/reasoning-traces/[traceId]（回放补全）
 *       ③ /api/workflow-runs/[id]/status（带 ActionReceipt / Memory 列表）
 *   - 三态齐全：loading / error / empty，不再"看不到推理链路"
 */

import { useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  ChevronDown,
  CheckCircle2,
  XCircle,
  PauseCircle,
  Loader2,
  CircleDashed,
  Brain,
  Database,
  Cpu,
  Sparkles,
  BookOpen,
  Plug,
  FileText,
  ShieldCheck,
  History,
  Wrench,
  Quote,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useReasoningChain, type ReasoningStepView, type ReasoningReferenceView } from "@/hooks/use-task-execution";

interface RawTraceStep {
  id?: string;
  type?: string;
  status?: string;
  label?: string;
  reasoning?: string;
}

interface RawTrace {
  traceId?: string;
  steps?: RawTraceStep[];
}

export interface ReasoningChainPanelProps {
  traceId?: string | null;
  trace?: RawTrace | null;
  workflowRunId?: string | null;
  streaming?: boolean;
  defaultOpen?: boolean;
  className?: string;
}

type GroupKey = "decision" | "memory" | "execution" | "generation" | "other";

const GROUP_DEF: Record<GroupKey, { label: string; Icon: typeof Cpu }> = {
  decision: { label: "决策", Icon: Cpu },
  memory: { label: "记忆检索", Icon: Database },
  execution: { label: "执行", Icon: Sparkles },
  generation: { label: "模型推理", Icon: Brain },
  other: { label: "其他", Icon: Wrench },
};

function groupStepType(type: string): GroupKey {
  const t = (type || "").toLowerCase();
  if (
    t === "intent.parse" ||
    t === "model.route" ||
    t === "guardrail.check" ||
    t === "workflow.plan" ||
    t === "proposal.generate" ||
    t === "fallback.triggered" ||
    t === "intent.classify" ||
    t === "policy.check" ||
    t === "policy.evaluate"
  ) {
    return "decision";
  }
  if (t === "memory.recall" || t === "memory.retrieve") return "memory";
  if (t === "skill.select" || t === "connector.call" || t === "skill.call" || t === "connector.invoke") {
    return "execution";
  }
  if (t === "llm.generate" || t === "llm.stream") return "generation";
  return "other";
}

function StatusIcon({ status }: { status: string }) {
  const s = (status || "").toLowerCase();
  if (s === "running" || s === "in_progress") {
    return <Loader2 className="size-3 text-info animate-spin" />;
  }
  if (s === "passed" || s === "completed" || s === "success") {
    return <CheckCircle2 className="size-3 text-success" />;
  }
  if (s === "error" || s === "failed") return <XCircle className="size-3 text-danger" />;
  if (s === "blocked" || s === "fallback") return <PauseCircle className="size-3 text-warning" />;
  return <CircleDashed className="size-3 text-muted-foreground" />;
}

function badgeClassName(steps: ReasoningStepView[]) {
  const hasError = steps.some((s) => s.status === "error" || s.status === "failed");
  const hasFallback = steps.some((s) => s.status === "blocked" || s.status === "fallback");
  const hasRunning = steps.some((s) => s.status === "running" || s.status === "in_progress");
  return cn(
    "h-5 px-2 text-[11px]",
    hasError
      ? "bg-danger/10 text-danger border-danger/20"
      : hasFallback
        ? "bg-warning/10 text-warning border-warning/30"
        : hasRunning
          ? "bg-info/10 text-info border-info/30"
          : "bg-secondary text-secondary-foreground border-border",
  );
}

const REF_META: Record<
  ReasoningReferenceView["type"],
  { label: string; Icon: typeof Database; className: string }
> = {
  memory: { label: "记忆", Icon: Database, className: "text-info" },
  skill: { label: "技能", Icon: Sparkles, className: "text-brand" },
  connector: { label: "连接器", Icon: Plug, className: "text-info" },
  policy: { label: "策略", Icon: ShieldCheck, className: "text-warning" },
  knowledge: { label: "知识", Icon: BookOpen, className: "text-success" },
  document: { label: "文档", Icon: FileText, className: "text-muted-foreground" },
  action_receipt: { label: "执行凭据", Icon: History, className: "text-primary" },
  other: { label: "其他", Icon: Wrench, className: "text-muted-foreground" },
};

/**
 * 脱敏错误消息：移除文件路径、行号、堆栈跟踪
 * 只保留用户可读的错误类型和描述
 */
function sanitizeErrorMessage(msg: string): string {
  return msg
    // 移除文件路径+行号（如 chat-handler.ts:123:45）
    .replace(/\w+\.(ts|js|tsx|jsx):\d+:\d+/g, "[源码位置]")
    // 移除 at 开头的堆栈行
    .replace(/\bat\s+\w[\w.]*\s*\([^)]*\)/g, "[调用栈]")
    // 移除 node:internal 路径
    .replace(/node:internal\/[^\s]+/g, "[内部模块]")
    // 限制长度
    .slice(0, 150);
}

function StepRow({ step }: { step: ReasoningStepView }) {
  return (
    <div className="ml-1 pl-3 border-l-2 border-border/50 flex flex-col gap-2 mt-0.5" data-testid="trace-step-row">
      <div className="flex items-center gap-2 flex-wrap">
        <StatusIcon status={step.status} />
        <span className="font-medium text-foreground text-xs">{step.label}</span>
        {step.durationMs != null && (
          <span className="text-[10px] text-muted-foreground">{(step.durationMs / 1000).toFixed(1)}s</span>
        )}
        {step.modelUsed && (
          <Badge variant="outline" className="h-4 px-1.5 text-[10px] tracking-wider">
            {step.modelUsed}
          </Badge>
        )}
      </div>

      {/* reasoning 原文不在此处展示（由消息级 ThinkingBlock 统一呈现，避免同一内容两处重复）；
          这里展示「关键节点结论」= 工具/步骤 outputs.summary（脱敏、截断），
          让用户在不展开思考全文时也能看到每一步拿到了什么结论。 */}
      {(() => {
        const summary = step.outputs?.summary;
        if (typeof summary !== "string" || !summary.trim()) return null;
        return (
          <p
            data-testid="trace-step-summary"
            className="text-[11px] leading-relaxed text-muted-foreground line-clamp-2"
            title={summary}
          >
            {summary}
          </p>
        );
      })()}

      {step.dataSources && step.dataSources.length > 0 && (
        <div className="flex flex-col gap-1.5 mt-0.5">
          {step.dataSources.map((ds, idx) => {
            const meta = REF_META[ds.type as ReasoningReferenceView["type"]] || REF_META.other;
            const Icon = meta.Icon;
            return (
              <div
                key={ds.id || idx}
                className="rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs flex flex-col gap-0.5"
              >
                <div className="flex items-center gap-1.5">
                  <Icon className={cn("size-3 shrink-0", meta.className)} />
                  <span className="text-[10px] text-muted-foreground">{meta.label}</span>
                  <span className="font-medium text-foreground truncate">{ds.label}</span>
                </div>
                {ds.excerpt && (
                  <p className="text-muted-foreground leading-relaxed text-[10px] line-clamp-2">
                    {ds.excerpt.length > 200 ? ds.excerpt.slice(0, 200) + "…" : ds.excerpt}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {step.errorMessage && (
        <p className="text-[11px] text-danger line-clamp-2">
          {/* 脱敏：移除文件路径、行号、堆栈跟踪，只保留用户可读的错误描述 */}
          {sanitizeErrorMessage(step.errorMessage)}
        </p>
      )}
    </div>
  );
}

function GroupSection({ groupKey, steps }: { groupKey: GroupKey; steps: ReasoningStepView[] }) {
  const [open, setOpen] = useState(false);
  const def = GROUP_DEF[groupKey];
  const Icon = def.Icon;
  const suffix =
    groupKey === "memory"
      ? `命中 ${steps.reduce((acc, s) => acc + (s.dataSources?.length ?? 0), 0)} 条 · ${steps.length} 步`
      : `${steps.length} 步`;

  return (
    <details
      data-testid="trace-group"
      data-group-key={groupKey}
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="group rounded-md border border-border/60 bg-background overflow-hidden"
    >
      <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors list-none [&::-webkit-details-marker]:hidden">
        <ChevronDown
          className={cn(
            "size-3.5 text-muted-foreground transition-transform",
            open ? "rotate-180" : "rotate-0",
          )}
        />
        <Icon className="size-3 text-muted-foreground" />
        <span className="text-xs font-medium text-foreground">{def.label}</span>
        <Badge variant="outline" className={badgeClassName(steps)}>
          {suffix}
        </Badge>
      </summary>
      {open && (
        <div className="px-3 py-2.5 border-t border-border/50 bg-muted/10 space-y-3">
          {steps.map((step) => (
            <StepRow key={step.id} step={step} />
          ))}
        </div>
      )}
    </details>
  );
}

function ReferenceCard({ reference: r }: { reference: ReasoningReferenceView }) {
  const meta = REF_META[r.type] || REF_META.other;
  const Icon = meta.Icon;
  return (
    <div
      data-testid="trace-reference-card"
      data-ref-type={r.type}
      className="rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs flex flex-col gap-0.5"
    >
      <div className="flex items-center gap-1.5">
        <Icon className={cn("size-3 shrink-0", meta.className)} />
        <span className="text-[10px] text-muted-foreground">{meta.label}</span>
        <span className="font-medium text-foreground truncate flex-1">{r.label}</span>
        {r.source && (
          <code className="text-[10px] text-muted-foreground truncate max-w-[120px]">{r.source}</code>
        )}
      </div>
      {r.excerpt && (
        <p className="text-muted-foreground leading-relaxed text-[11px] line-clamp-2 flex items-start gap-1">
          <Quote className="size-2.5 mt-0.5 shrink-0 opacity-50" />
          {r.excerpt}
        </p>
      )}
    </div>
  );
}

export function ReasoningChainPanel({
  traceId,
  trace,
  workflowRunId,
  streaming = false,
  defaultOpen = false,
  className,
}: ReasoningChainPanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const { loading, error, steps, references, traceId: actualTraceId } = useReasoningChain({
    traceId: traceId || null,
    workflowRunId: workflowRunId || null,
    liveTrace: trace,
    streaming,
  });

  const groups = useMemo(() => {
    const buckets: Record<GroupKey, ReasoningStepView[]> = {
      decision: [],
      memory: [],
      execution: [],
      generation: [],
      other: [],
    };
    for (const s of steps) {
      buckets[groupStepType(s.type)].push(s);
    }
    return (Object.keys(buckets) as GroupKey[])
      .map((k) => ({ key: k, steps: buckets[k] }))
      .filter((g) => g.steps.length > 0);
  }, [steps]);

  const totalSteps = steps.length;
  const totalRefs = references.length;

  // 流式过程中尚无推理步骤/参考时不渲染面板，避免空条框
  if (streaming && totalSteps === 0 && totalRefs === 0) return null;

  return (
    <div
      data-testid="reasoning-chain-panel"
      className={cn("overflow-hidden group/rcp", className)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="切换 AI 推理过程"
        // 折叠态压缩为紧凑药丸：减小 padding、icon、字号，与 TaskExecutionPanel 保持一致的视觉权重
        className={cn(
          "flex w-full items-center justify-between gap-2 py-0.5 text-left",
          "text-muted-foreground hover:text-foreground transition-colors",
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Brain className="size-3 shrink-0" />
          {/* 折叠态：仅显示紧凑计数徽章，避免在对话末尾形成第二条显眼的"调试输出"行 */}
          {!open && (totalSteps > 0 || totalRefs > 0) && (
            <span
              data-testid="reasoning-chain-compact-badge"
              className="inline-flex items-center gap-0.5 rounded-full bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground leading-none group-hover/rcp:hidden"
            >
              {totalSteps > 0 ? `${totalSteps} 步` : `${totalRefs} 参`}
            </span>
          )}
          {/* 完整描述：默认 hidden，展开态常驻显示，hover 时由 group-hover/rcp 唤起
              文字始终在 DOM 中（满足 a11y 与既有 getByRole/getByText 测试） */}
          <span
            className={cn(
              "items-center gap-1 text-[11px] truncate",
              open
                ? "inline-flex"
                : "hidden group-hover/rcp:inline-flex",
            )}
          >
            <span>查看 AI 推理过程</span>
            {(totalSteps > 0 || totalRefs > 0) && (
              <span className="opacity-70">
                {totalSteps > 0 && `· ${groups.length} 组 · ${totalSteps} 步`}
                {totalRefs > 0 && ` · ${totalRefs} 条参考`}
              </span>
            )}
          </span>
          {loading && <Loader2 className="size-3 text-primary animate-spin shrink-0" />}
          {error && <span className="text-[10px] text-danger truncate">（{error}）</span>}
        </div>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200",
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
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="px-3 pb-3 pt-1 space-y-3">
              {loading && (
                <div className="space-y-2">
                  <Skeleton className="h-3 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-3 w-5/6" />
                </div>
              )}

              {!loading && error && (
                <div className="text-[11px] text-danger">推理链路加载失败：{error}</div>
              )}

              {!loading && !error && totalSteps === 0 && totalRefs === 0 && (
                <div className="space-y-1 text-[11px] text-muted-foreground">
                  <p className="text-foreground/80">这次对话暂无完整推理链路记录。</p>
                  <p>普通 LLM 问答（不触发 trace）会显示此状态；交付型任务的推理过程会同步显示在这里。</p>
                </div>
              )}

              {totalSteps > 0 && (
                <div className="space-y-2" data-testid="trace-groups-container">
                  {groups.map((g) => (
                    <GroupSection key={g.key} groupKey={g.key} steps={g.steps} />
                  ))}
                </div>
              )}

              {totalRefs > 0 && (
                <div
                  data-testid="trace-references-section"
                  className="rounded-md border border-border/60 bg-background p-2.5 space-y-2"
                >
                  <div className="flex items-center gap-1.5">
                    <Quote className="size-3 text-muted-foreground" />
                    <span className="text-xs font-medium text-foreground">参考资料溯源</span>
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {totalRefs} 条
                    </Badge>
                  </div>
                  <div className="space-y-1.5">
                    {references.map((r) => (
                      <ReferenceCard key={`${r.type}-${r.id}`} reference={r} />
                    ))}
                  </div>
                </div>
              )}

              {actualTraceId && (
                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span>traceId:</span>
                  <code className="rounded bg-muted px-1.5 py-0.5">{actualTraceId}</code>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default ReasoningChainPanel;
