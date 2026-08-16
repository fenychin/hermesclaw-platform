"use client";

/**
 * Pipeline Console（ORRIX §3.4.3）——九段流水线横向可视化
 * 顶部 RunStatusBar 六字段 + 九段节点卡片（状态/耗时/成本/Receipt）+ 证据审计面板。
 * 四问：输入=参考视频/Persona/素材；AI 决策=脚本/抽卡；执行证据=回执/审计；人工控制点=审批。
 */
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/common/page-header";
import { ActionReceiptList } from "@/components/pages/new/action-receipt-list";
import { GrowthRunStatusBar, type GrowthRunProjection } from "@/components/growth/run-status-bar";
import { PipelineStepper, type PipelineStage } from "@/components/growth/pipeline-stepper";

/**
 * 九段流水线结构定义（标签固定）。状态/耗时/成本/回执由 StepRun/NodeRun 真实数据驱动，
 * 此处不硬编码假进度（F5 修复）：无真实数据时统一「等待」，由投影 API 回填。
 */
const STAGES: PipelineStage[] = [
  { id: "ingest", label: "反拆", status: "waiting" },
  { id: "script", label: "脚本", status: "waiting" },
  { id: "voice", label: "声音", status: "waiting" },
  { id: "generate", label: "生成", status: "waiting" },
  { id: "select", label: "抽卡", status: "waiting" },
  { id: "compose", label: "合成", status: "waiting" },
  { id: "cover", label: "封面", status: "waiting" },
  { id: "distribute", label: "分发", status: "waiting" },
  { id: "monitor", label: "监控", status: "waiting" },
];

export default function PipelineConsoleClient() {
  const { runId } = useParams<{ runId: string }>();

  const { data } = useQuery({
    queryKey: ["growth-run", runId],
    queryFn: async () => {
      const res = await fetch(`/api/growth/outbound/runs/${runId}`);
      const body = await res.json();
      return body.success ? (body.data.projection as GrowthRunProjection) : null;
    },
  });

  return (
    <div className="flex flex-col gap-4 p-6">
      <PageHeader title="Pipeline Console" description="九段流水线横向可视化 + 运行状态条 + 证据审计面板" />

      {data && <GrowthRunStatusBar projection={data} simulated={data.receiptCompleteness === "SIMULATED"} />}

      <PipelineStepper stages={STAGES} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <div className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-semibold mb-3">阶段工作区</h3>
          <p className="text-sm text-muted-foreground">
            各阶段产物（反拆分析 / 脚本分镜表 / 音轨 / 成片 / 分发卡片）随流水线执行逐步产出，由 StepRun/NodeRun 真实数据驱动。
          </p>
        </div>
        <ActionReceiptList workflowRunId={runId} pollingEnabled />
      </div>
    </div>
  );
}
