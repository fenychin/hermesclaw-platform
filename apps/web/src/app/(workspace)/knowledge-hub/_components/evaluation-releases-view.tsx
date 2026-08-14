"use client";

/**
 * Evaluation & Releases 视图（KB-6）
 * 展示 baseline vs candidate 的评估报告（pass / warning / fail）、审批状态与回滚入口。
 */
import type { EvaluationReportView, IndexSnapshotView } from "@/lib/knowledge-types";

const STATUS_LABEL: Record<string, string> = {
  pass: "通过",
  warning: "警告",
  fail: "失败",
};

export function EvaluationReleasesView({
  reports,
  snapshots,
  loading,
}: {
  reports: EvaluationReportView[];
  snapshots: IndexSnapshotView[];
  loading: boolean;
}) {
  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载评估报告…</div>;
  }
  if (reports.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-8 text-center">
        暂无评估报告。构建 candidate 快照并运行金标数据集评估后，这里会展示发布门禁状态。
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {reports.map((r) => {
        const candidate = snapshots.find((s) => s.indexSnapshotId === r.candidateIndexSnapshotId);
        const baseline = snapshots.find((s) => s.indexSnapshotId === r.baselineIndexSnapshotId);
        return (
          <div key={r.evaluationId} className="border rounded-xl p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="font-medium">评估 {r.evaluationId.slice(0, 8)}</div>
              <span
                className={
                  r.status === "pass"
                    ? "text-green-600 font-medium"
                    : r.status === "warning"
                      ? "text-amber-600 font-medium"
                      : "text-red-600 font-medium"
                }
              >
                {STATUS_LABEL[r.status]}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="bg-muted/40 rounded p-2">
                <div className="text-muted-foreground">candidate 快照</div>
                <div className="font-mono">{r.candidateIndexSnapshotId.slice(0, 12)}</div>
                <div className="text-muted-foreground mt-1">状态：{candidate?.status ?? "—"}</div>
              </div>
              <div className="bg-muted/40 rounded p-2">
                <div className="text-muted-foreground">baseline 快照</div>
                <div className="font-mono">{r.baselineIndexSnapshotId.slice(0, 12)}</div>
                <div className="text-muted-foreground mt-1">状态：{baseline?.status ?? "—"}</div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
              <div>引用覆盖率：{(r.citationCoverage * 100).toFixed(0)}%</div>
              <div>忠实度：{(r.faithfulnessScore * 100).toFixed(0)}%</div>
              <div>检索相关性：{(r.retrievalRelevance * 100).toFixed(0)}%</div>
              <div>ACL 拒绝正确率：{(r.aclDenialAccuracy * 100).toFixed(0)}%</div>
              <div>新鲜度：{(r.freshnessScore * 100).toFixed(0)}%</div>
              <div>数据集版本：{r.datasetVersion}</div>
            </div>

            <div className="mt-2 text-xs text-muted-foreground flex items-center justify-between">
              <span>policySnapshotId：{r.policySnapshotId.slice(0, 12)}</span>
              {candidate?.approvalId && <span>审批：{candidate.approvalId.slice(0, 12)}</span>}
            </div>

            {r.status !== "pass" && (
              <div className="mt-2 text-xs text-amber-600">
                评估未通过，candidate 快照被阻断发布，已生成治理提案。
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
