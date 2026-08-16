"use client";

/**
 * 抽卡室（ORRIX §3.4.4）——选择式审批专页（ADR-001 D2：ShotSelection 行业表 + 二元放行门）
 * 数据源：/api/growth/factory/shots?scriptId=...（真实 API，F5 修复：删 DEMO 数据）
 */
import { useParams, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { ShotCandidateGrid, type ShotRow } from "@/components/growth/shot-candidate-grid";
import { CostMeter } from "@/components/growth/cost-meter";

interface ApiShot {
  shotId: string;
  candidates: Array<{ id: string; assetId: string; candidateIndex: number; provider: string; cost: number }>;
  selectedCandidateId?: string;
}

export default function StudioClient() {
  const { runId } = useParams<{ runId: string }>();
  const searchParams = useSearchParams();
  const scriptId = searchParams.get("scriptId") ?? "";

  const { data, isLoading } = useQuery({
    queryKey: ["growth-shots", scriptId],
    queryFn: async () => {
      if (!scriptId) return { shots: [] as ApiShot[] };
      const res = await fetch(`/api/growth/factory/shots?scriptId=${encodeURIComponent(scriptId)}`);
      const body = await res.json();
      return (body?.data ?? { shots: [] }) as { shots: ApiShot[] };
    },
    enabled: !!scriptId,
  });

  const shots: ShotRow[] = (data?.shots ?? []).map((s, i) => ({
    shotId: s.shotId,
    order: i,
    prompt: `分镜 ${s.shotId}`,
    candidates: s.candidates.map((c) => ({
      id: c.id,
      assetId: c.assetId,
      candidateIndex: c.candidateIndex,
      provider: c.provider,
      cost: c.cost,
    })),
    selectedCandidateId: s.selectedCandidateId,
  }));

  const selectedCount = shots.filter((s) => s.selectedCandidateId).length;
  const totalCost = shots.reduce((sum, s) => sum + s.candidates.reduce((c, x) => c + x.cost, 0), 0);

  return (
    <div className="flex flex-col gap-4 p-6">
      <PageHeader title="抽卡室" description="每镜选 1，允许单镜重抽限 1 次，提交写 ShotSelection 审计" />

      {!scriptId ? (
        <div className="rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          缺少 scriptId 参数（从 Pipeline Console 进入可携带脚本 ID）。
        </div>
      ) : isLoading ? (
        <div className="text-sm text-muted-foreground">加载分镜候选…</div>
      ) : shots.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          暂无分镜候选，先完成「视频生成」阶段产生候选。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_280px]">
          <ShotCandidateGrid shots={shots} />

          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-card p-3 text-sm">
              <div className="mb-1 font-medium">已选 {selectedCount}/{shots.length}</div>
              <div className="text-xs text-muted-foreground">剩余重抽次数：每镜 1 次</div>
            </div>
            <CostMeter spent={totalCost} limit={30} />
            <Button className="w-full" disabled={selectedCount < shots.length}>
              确认选片并进入合成
            </Button>
            <p className="text-xs text-muted-foreground">
              提交即写入 ShotSelection 审计（选择人/时间/理由），并经「确认选片并进入合成」二元放行门进入合成。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
