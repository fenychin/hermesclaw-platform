"use client";

/**
 * PipelineStepper —— 九段流水线横向可视化（ORRIX §3.4.3 核心差异化 UI）
 * 每段节点卡片：状态 / 耗时 / 成本 / Receipt 状态，点击展开该段工作区。
 *
 * Vercel 风格对齐（v3.1）：
 *  —— 节点卡片统一 rounded-lg + border-border，去除 bg-brand/5 等 tint
 *  —— active 态用 border-foreground + bg-secondary（单色层次）
 *  —— 失败/待审批态用语义色边框（border-danger/40, border-warning/40），不加 bg tint
 *  —— 连接线统一 bg-border
 */
import { CheckCircle2, Loader2, Circle, AlertTriangle, Shield } from "lucide-react";
import { cn } from "@/lib/utils";

export interface PipelineStage {
  id: string;
  label: string;
  status: "waiting" | "running" | "completed" | "failed" | "pending-approval";
  durationMs?: number;
  cost?: number;
  receipt?: "none" | "pending" | "complete";
  onSelect?: () => void;
}

function StageIcon({ status }: { status: PipelineStage["status"] }) {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="size-4 text-success" />;
    case "running":
      return <Loader2 className="size-4 animate-spin text-foreground" />;
    case "failed":
      return <AlertTriangle className="size-4 text-danger" />;
    case "pending-approval":
      return <Shield className="size-4 text-warning" />;
    default:
      return <Circle className="size-4 text-muted-foreground" />;
  }
}

const STAGE_LABEL: Record<PipelineStage["status"], string> = {
  waiting: "等待",
  running: "运行",
  completed: "完成",
  failed: "失败",
  "pending-approval": "待审批",
};

export function PipelineStepper({
  stages,
  activeId,
  onSelect,
}: {
  stages: PipelineStage[];
  activeId?: string;
  onSelect?: (id: string) => void;
}) {
  return (
    <div className="flex items-start gap-0 overflow-x-auto pb-2">
      {stages.map((stage, i) => {
        const active = stage.id === activeId;
        return (
          <div key={stage.id} className="flex items-start">
            <button
              type="button"
              onClick={() => (stage.onSelect ?? onSelect)?.(stage.id)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors shrink-0",
                active ? "border-foreground bg-secondary" : "border-border bg-card hover:bg-accent",
                stage.status === "failed" && "border-danger/40",
                stage.status === "pending-approval" && "border-warning/40",
              )}
            >
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <StageIcon status={stage.status} />
                {stage.label}
              </div>
              <div className="text-[10px] text-muted-foreground">
                {STAGE_LABEL[stage.status]}
                {stage.durationMs != null && ` · ${(stage.durationMs / 1000).toFixed(1)}s`}
                {stage.cost != null && ` · $${stage.cost}`}
                {stage.receipt === "complete" && " · 回执✓"}
              </div>
            </button>
            {i < stages.length - 1 && (
              <div className="mt-3 h-px w-4 shrink-0 bg-border" />
            )}
          </div>
        );
      })}
    </div>
  );
}
