"use client";

/**
 * Run Console 三栏（ORRIX §3.3.3）
 * 左：流水线阶段；中：阶段工作区；右：证据与审计面板
 * 四问：输入=当前输入；AI 决策=评分；执行证据=事件/回执；人工控制点=审批。
 */
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Circle, CheckCircle2, Loader2, Shield, FileText } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { ActionReceiptList } from "@/components/pages/new/action-receipt-list";
import { AuditTracePanel } from "@/components/m8/AuditTracePanel";
import { GrowthRunStatusBar, type GrowthRunProjection } from "@/components/growth/run-status-bar";
import { cn } from "@/lib/utils";

const PIPELINE = ["研究", "评分", "审批", "草稿", "发送", "评估"];

export default function RunConsoleClient() {
  const { runId } = useParams<{ runId: string }>();

  const { data } = useQuery({
    queryKey: ["growth-run", runId],
    queryFn: async () => {
      const res = await fetch(`/api/growth/outbound/runs/${runId}`);
      const body = await res.json();
      if (!body.success) return null;
      return body.data.projection as GrowthRunProjection;
    },
  });

  const currentStageIndex = data ? Math.min(PIPELINE.length - 1, Math.max(0, PIPELINE.findIndex((s) => data.stage.includes(s)))) : 0;

  return (
    <div className="flex flex-col gap-4 p-6">
      <PageHeader title="Run Console" description="三栏：流水线阶段 / 阶段工作区 / 证据审计面板" />

      {data ? (
        <GrowthRunStatusBar projection={data} simulated={data.receiptCompleteness === "SIMULATED"} />
      ) : (
        <div className="text-sm text-muted-foreground">加载运行状态…</div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[200px_1fr_320px]">
        {/* 左栏：流水线阶段 */}
        <div className="space-y-1 rounded-xl border border-border bg-card p-3">
          <h3 className="text-sm font-semibold mb-2">流水线阶段</h3>
          {PIPELINE.map((stage, i) => {
            const active = i === currentStageIndex;
            const done = i < currentStageIndex;
            return (
              <div
                key={stage}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                  active ? "bg-brand/10 text-brand" : done ? "text-emerald-600" : "text-muted-foreground",
                )}
              >
                {done ? (
                  <CheckCircle2 className="size-4" />
                ) : active ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Circle className="size-4" />
                )}
                {stage}
              </div>
            );
          })}
        </div>

        {/* 中栏：阶段工作区 */}
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold mb-3">阶段工作区 · {PIPELINE[currentStageIndex]}</h3>
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
            <FileText className="size-4 mt-0.5 shrink-0" />
            <p>
              当前阶段工作区展示该阶段产物（线索表格 / 草稿 diff 编辑器）。
              评分结果、外展草稿经人工审批后才会推进到发送阶段。
            </p>
          </div>
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-amber-700">
            <Shield className="size-4 mt-0.5 shrink-0" />
            <p>人工控制点：线索清单需 SALES_MANAGER 审批；测试发送需 approve-test-send 二元放行。</p>
          </div>
        </div>

        {/* 右栏：证据与审计面板 */}
        <div className="space-y-4">
          <ActionReceiptList workflowRunId={runId} pollingEnabled={data?.eventStreamStatus !== "completed"} />
          <AuditTracePanel targetId={runId} workspaceId="default" />
        </div>
      </div>
    </div>
  );
}
