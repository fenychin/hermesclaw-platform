"use client";

/**
 * Retrieval Evidence 视图（KB-2）
 * 展示一次查询的答案状态、证据项、来源摘要、定位器、ACL 决策与置信度。
 * 证据项可跳转到来源摘要（内联展开）与审计 Trace。
 */
import { useState } from "react";
import type { KnowledgeQueryView, KnowledgeAnswerStatus } from "@/lib/knowledge-types";

const ANSWER_STATUS_LABEL: Record<KnowledgeAnswerStatus, string> = {
  grounded: "有据可依",
  insufficient_evidence: "证据不足",
  access_denied: "访问被拒",
  approval_required: "需要审批",
  service_degraded: "服务降级",
};

function locatorText(locator: KnowledgeQueryView["evidence"][number]["locator"]): string {
  switch (locator.type) {
    case "page":
      return `第 ${locator.page} 页`;
    case "paragraph":
      return `段落 ${locator.paragraph}`;
    case "image_region":
      return `图像区域 [${locator.region.join(", ")}]`;
    case "video_timecode":
      return `时间码 ${locator.startMs}–${locator.endMs}ms`;
    case "design_token":
      return `Design Token: ${locator.tokenPath}`;
    case "component":
      return `组件: ${locator.componentId}`;
  }
}

export function EvidenceView({ queries, loading }: { queries: KnowledgeQueryView[]; loading: boolean }) {
  const [expandedQuery, setExpandedQuery] = useState<string | null>(null);

  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载检索证据中…</div>;
  }
  if (queries.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-8 text-center">
        暂无检索记录。发起一次知识查询后，这里会展示答案如何产生。
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {queries.map((q) => {
        const expanded = expandedQuery === q.queryId;
        return (
          <div key={q.queryId} className="border rounded-xl p-4">
            <button
              type="button"
              onClick={() => setExpandedQuery(expanded ? null : q.queryId)}
              className="w-full text-left flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="font-medium truncate">{q.query}</div>
                <div className="text-xs text-muted-foreground mt-1 flex gap-3 flex-wrap">
                  <span>状态：{ANSWER_STATUS_LABEL[q.answerStatus]}</span>
                  <span>证据：{q.evidence.length} 条</span>
                  <span>置信度：{q.retrievalConfidence.toFixed(2)}</span>
                  <span className="font-mono">索引 {q.indexSnapshotId ? q.indexSnapshotId.slice(0, 8) : "—"}</span>
                </div>
              </div>
              <span className="text-muted-foreground text-xs shrink-0">{expanded ? "收起" : "展开"}</span>
            </button>

            {expanded && (
              <div className="mt-3 space-y-2 border-t pt-3">
                {q.evidence.length === 0 ? (
                  <div className="text-xs text-muted-foreground">
                    无证据条目（{ANSWER_STATUS_LABEL[q.answerStatus]}，未编造答案）。
                  </div>
                ) : (
                  q.evidence.map((e) => (
                    <div key={e.evidenceId} className="text-xs bg-muted/40 rounded-lg p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-muted-foreground">{e.sourceDigest.slice(0, 16)}</span>
                        <span className="font-medium">{locatorText(e.locator)}</span>
                      </div>
                      <div className="text-muted-foreground flex gap-3 flex-wrap">
                        <span>ACL 决策：{e.aclDecisionId.slice(0, 8)}</span>
                        <span>相关度：{e.relevanceScore.toFixed(3)}</span>
                        <span className="font-mono">资产版本 {e.assetVersionId.slice(0, 8)}</span>
                      </div>
                      <a
                        href={`/api/audit?traceId=${encodeURIComponent(q.auditTraceId)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary text-xs hover:underline"
                      >
                        查看审计 Trace →
                      </a>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
