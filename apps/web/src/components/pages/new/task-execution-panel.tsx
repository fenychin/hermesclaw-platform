"use client";

/**
 * TaskExecutionPanel — 任务执行面板（TodoList 风格）
 *
 * HermesClaw V3 P0-M11：
 *   - 取代原 ExecutionCollapser（"任务执行"区）
 *   - 行为类似 TodoList：可勾选/可观进度/可分源/可点击跳转
 *   - 数据来源：
 *       ① workflowRunId → /api/workflow-runs/[id]/status.plan.steps（交付任务）
 *       ② 否则 → msgTrace.steps（纯 chat 的内部步骤）
 *   - 三态齐全：loading / error / empty，不再"0/2 步已完成"假数据
 */

import { useState, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  ChevronDown,
  CheckCircle2,
  Loader2,
  XCircle,
  Circle,
  Terminal,
  AlertTriangle,
  SkipForward,
  ListTodo,
  ExternalLink,
  Clock,
  Bot,
  RefreshCw,
} from "lucide-react";
import {
  useTaskExecution,
  type TaskExecutionItem,
  type TaskExecutionStatus,
} from "@/hooks/use-task-execution";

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

export interface TaskExecutionPanelProps {
  /** 关联 workflowRunId（deliverable 必填，纯 chat 为空） */
  workflowRunId?: string | null;
  /** 退化数据：SSE 实时或持久化的 trace */
  trace?: RawTrace | null;
  /** 流式输出中（关闭轮询 + 改用 live trace） */
  streaming?: boolean;
  /** 是否默认展开 */
  defaultOpen?: boolean;
  /** 跳转到工作流详情的回调 */
  onOpenWorkflowRun?: (workflowRunId: string) => void;
  /** 额外类名 */
  className?: string;
}

// 状态 → 图标 / 文本 / 边框色
const STATUS_META: Record<
  TaskExecutionStatus,
  { label: string; Icon: typeof CheckCircle2; className: string }
> = {
  pending: { label: "待执行", Icon: Circle, className: "text-hint" },
  running: { label: "进行中", Icon: Loader2, className: "text-primary" },
  completed: { label: "已完成", Icon: CheckCircle2, className: "text-success" },
  failed: { label: "失败", Icon: XCircle, className: "text-danger" },
  skipped: { label: "已跳过", Icon: SkipForward, className: "text-muted-foreground" },
  blocked: { label: "待审批", Icon: AlertTriangle, className: "text-warning" },
};

// 来源 → 标签色
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const SOURCE_LABEL: Record<TaskExecutionItem["source"], string> = {
  plan: "交付计划",
  trace: "推理过程",
  inferred: "推断",
};

// 节点类型 → 中文标签（核心类型）
const NODE_TYPE_LABEL: Record<string, string> = {
  "agent-call": "智能体调用",
  "skill-call": "技能调用",
  "connector-call": "连接器调用",
  "llm.generate": "模型推理",
  "memory.retrieve": "记忆检索",
  "policy.check": "策略校验",
  "policy.evaluate": "策略评估",
  "task.dispatch": "任务派发",
  "data.transform": "数据转换",
  "user.input": "用户输入",
  "system.notify": "系统通知",
};

/** 单个 Todo 项（参考 GitHub-style checklist） */
function TodoItem({ item, onOpenWorkflow }: { item: TaskExecutionItem; onOpenWorkflow?: () => void }) {
  const meta = STATUS_META[item.status] || STATUS_META.pending;
  const isInteractive = item.status === "completed";

  return (
    <li
      data-testid={`task-item-${item.id}`}
      className={cn(
        "group flex items-start gap-3 rounded-lg border border-transparent px-2.5 py-2",
        "hover:border-border hover:bg-muted/40 transition-colors",
        item.status === "failed" && "bg-danger/5 border-danger/20",
        item.status === "running" && "bg-primary/5 border-primary/20",
      )}
    >
      {/* 状态图标 + 复选框感 */}
      <button
        type="button"
        aria-label={meta.label}
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border",
          item.status === "completed"
            ? "border-success bg-success text-success-foreground"
            : "border-border bg-background",
          isInteractive && "cursor-default",
        )}
        disabled={!isInteractive}
      >
        {item.status === "completed" && <CheckCircle2 className="size-3" />}
        {item.status === "running" && <Loader2 className="size-3 animate-spin text-primary" />}
        {item.status === "failed" && <XCircle className="size-3 text-danger" />}
        {item.status === "pending" && <Circle className="size-3 text-hint" />}
        {item.status === "blocked" && <AlertTriangle className="size-3 text-warning" />}
        {item.status === "skipped" && <SkipForward className="size-3 text-muted-foreground" />}
      </button>

      <div className="flex-1 min-w-0">
        {/* 第一行：任务名 + 状态徽章 */}
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className={cn(
              "text-sm leading-tight",
              item.status === "completed" ? "text-foreground line-through decoration-success/60" : "text-foreground",
              item.status === "failed" && "text-danger line-through decoration-danger/60",
            )}
          >
            {item.label}
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
              "bg-muted text-muted-foreground",
            )}
          >
            {meta.label}
          </span>
          {item.source === "plan" && (
            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              交付计划
            </span>
          )}
          {item.hasExternalSideEffect && (
            <span className="rounded-full bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning">
              外部副作用
            </span>
          )}
        </div>

        {/* 第二行：描述 */}
        {item.description && item.description !== item.label && (
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground line-clamp-2">
            {item.description}
          </p>
        )}

        {/* 第三行：节点类型 / 责任人 / 时间 */}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
          {item.nodeType && (
            <span className="inline-flex items-center gap-1">
              <Bot className="size-2.5" />
              {NODE_TYPE_LABEL[item.nodeType] || item.nodeType}
            </span>
          )}
          {item.owner && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-2.5" />
              {item.owner}
            </span>
          )}
          {item.durationMs != null && item.status === "completed" && (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-2.5" />
              {(item.durationMs / 1000).toFixed(2)}s
            </span>
          )}
        </div>

        {/* 错误信息（失败时显示） */}
        {item.errorMessage && item.status === "failed" && (
          <p className="mt-1 text-[11px] text-danger line-clamp-2">
            {item.errorMessage}
          </p>
        )}
      </div>

      {onOpenWorkflow && (
        <button
          type="button"
          onClick={onOpenWorkflow}
          className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground"
          aria-label="查看工作流详情"
        >
          <ExternalLink className="size-3.5" />
        </button>
      )}
    </li>
  );
}

/** 空状态 / 错误 / 加载态 */
function PanelFeedback({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-3 pb-3 pt-1 text-xs text-muted-foreground">{children}</div>
  );
}

export function TaskExecutionPanel({
  workflowRunId,
  trace,
  streaming = false,
  defaultOpen = false,
  onOpenWorkflowRun,
  className,
}: TaskExecutionPanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const { loading, error, items, progress, fromPlan } = useTaskExecution({
    workflowRunId,
    trace,
    streaming,
  });

  const completed = items.filter((i) => i.status === "completed").length;
  const failed = items.filter((i) => i.status === "failed").length;
  const total = items.length;

  const summary = useMemo(() => {
    if (loading) return "加载中…";
    if (error) return "加载失败";
    if (total === 0) return "暂无任务";
    if (failed > 0) return `${completed}/${total} 步已完成 · ${failed} 失败`;
    return `${completed}/${total} 步已完成`;
  }, [loading, error, total, completed, failed]);

  const progressPercent = fromPlan ? progress : (total > 0 ? Math.round((completed / total) * 100) : 0);

  return (
    <div
      data-testid="task-execution-panel"
      className={cn(
        "rounded-xl border border-border bg-muted/30 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          "flex w-full items-center justify-between gap-3 px-3 py-2 text-left",
          "hover:bg-muted/50 transition-colors",
        )}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {fromPlan ? (
            <ListTodo className="size-3.5 text-muted-foreground shrink-0" />
          ) : (
            <Terminal className="size-3.5 text-muted-foreground shrink-0" />
          )}
          <span className="text-xs font-medium text-foreground truncate">
            任务执行
          </span>
          <span className="text-xs text-muted-foreground truncate">· {summary}</span>
          {streaming && (
            <Loader2 className="size-3 text-primary animate-spin shrink-0" />
          )}
          {error && (
            <span className="text-[10px] text-danger truncate">（{error}）</span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {total > 0 && (
            <div className="hidden sm:flex items-center gap-1.5">
              <div className="h-1.5 w-16 rounded-full bg-background overflow-hidden">
                <div
                  className={cn(
                    "h-full rounded-full transition-all",
                    failed > 0 ? "bg-danger" : "bg-success",
                    streaming && "bg-primary",
                  )}
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span className="text-[10px] text-muted-foreground">{progressPercent}%</span>
            </div>
          )}
          <ChevronDown
            className={cn(
              "size-3.5 text-muted-foreground shrink-0 transition-transform duration-200",
              open && "rotate-180",
            )}
          />
        </div>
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
            <div className="px-2 pb-2 pt-1">
              {loading ? (
                <PanelFeedback>
                  <div className="flex items-center gap-2">
                    <Loader2 className="size-3 animate-spin" />
                    正在从交付计划加载任务清单…
                  </div>
                </PanelFeedback>
              ) : error ? (
                <PanelFeedback>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-danger">任务清单加载失败：{error}</span>
                    <RefreshCw className="size-3 text-muted-foreground" />
                  </div>
                </PanelFeedback>
              ) : items.length === 0 ? (
                <PanelFeedback>
                  <div className="space-y-1">
                    <p className="text-foreground/80">
                      这次对话未触发需要追踪的交付任务。
                    </p>
                    <p className="text-muted-foreground text-[11px]">
                      当 AI 回答关联到 WorkflowRun（例如代码改动、文件生成、部署等交付型请求）时，这里会显示真实计划步骤和运行时状态。
                    </p>
                  </div>
                </PanelFeedback>
              ) : (
                <ul className="space-y-0.5" data-testid="task-execution-list">
                  {items.map((item) => (
                    <TodoItem
                      key={item.id}
                      item={item}
                      onOpenWorkflow={
                        workflowRunId && onOpenWorkflowRun
                          ? () => onOpenWorkflowRun(workflowRunId)
                          : undefined
                      }
                    />
                  ))}
                </ul>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default TaskExecutionPanel;
