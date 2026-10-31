"use client";

/**
 * Retrieval Evidence 视图（KB-2）
 * 展示一次查询的答案状态、证据项、来源摘要、定位器、ACL 决策与置信度。
 * 证据项可跳转到来源摘要（内联展开）与审计 Trace。
 *
 * P2 检索工作台：顶部新增实时查询入口（此前查询 API 存在但无 UI 入口），
 * 支持检索模式选择与 topK 调节，证据卡片携带原文摘要（excerpt）与真实页码 locator。
 */
import { useState } from "react";
import { Search, Loader2 } from "lucide-react";
import { apiClient } from "@/lib/api-client";
import type { KnowledgeAnswerView, KnowledgeQueryView, KnowledgeAnswerStatus } from "@/lib/knowledge-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const ANSWER_STATUS_LABEL: Record<KnowledgeAnswerStatus, string> = {
  grounded: "有据可依",
  insufficient_evidence: "证据不足",
  access_denied: "访问被拒",
  approval_required: "需要审批",
  service_degraded: "服务降级",
};

const ANSWER_STATUS_CLASS: Record<KnowledgeAnswerStatus, string> = {
  grounded: "text-emerald-600 dark:text-emerald-400",
  insufficient_evidence: "text-amber-600 dark:text-amber-400",
  access_denied: "text-red-600 dark:text-red-400",
  approval_required: "text-amber-600 dark:text-amber-400",
  service_degraded: "text-muted-foreground",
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

/** P2 检索工作台：实时查询 → 证据卡片（原文摘要 + 页码定位 + 相关度）。 */
function RetrievalWorkbench({ onQueried }: { onQueried?: () => void }) {
  const [query, setQuery] = useState("");
  const [minCitations, setMinCitations] = useState(1);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<KnowledgeAnswerView | null>(null);

  async function handleRun() {
    const q = query.trim();
    if (!q || running) return;
    setRunning(true);
    setError(null);
    try {
      const answer = await apiClient.runKnowledgeQuery({ query: q, minCitations });
      setResult(answer);
      onQueried?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "查询失败");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="border rounded-lg p-4 space-y-3 bg-card">
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleRun();
          }}
          placeholder="输入问题，检索企业知识库（如：无理由退货政策是什么？）"
          className="flex-1"
          disabled={running}
        />
        <select
          value={minCitations}
          onChange={(e) => setMinCitations(Number(e.target.value))}
          className="h-9 rounded-md border bg-background px-2 text-sm"
          aria-label="最少证据数"
        >
          {[1, 3, 5].map((n) => (
            <option key={n} value={n}>证据 ≥{n}</option>
          ))}
        </select>
        <Button size="sm" onClick={() => void handleRun()} disabled={running || !query.trim()}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          检索
        </Button>
      </div>

      {error && <div className="text-xs text-red-600 dark:text-red-400">{error}</div>}

      {result && (
        <div className="space-y-2 border-t pt-3">
          <div className="flex items-center gap-3 flex-wrap text-xs">
            <span className={`font-medium ${ANSWER_STATUS_CLASS[result.answerStatus]}`}>
              {ANSWER_STATUS_LABEL[result.answerStatus]}
            </span>
            <span className="text-muted-foreground">置信度 {result.quality.retrievalConfidence.toFixed(2)}</span>
            <span className="text-muted-foreground">证据 {result.evidence.length} 条</span>
            <a
              href={`/api/audit?traceId=${encodeURIComponent(result.auditTraceId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              审计 Trace →
            </a>
          </div>
          {result.answerStatus !== "grounded" && result.evidence.length === 0 && (
            <div className="text-xs text-muted-foreground">
              本次查询未返回证据（{ANSWER_STATUS_LABEL[result.answerStatus]}）——可能原因：知识库无 active 快照（需评估发布）或当前主体无授权内容。
            </div>
          )}
          {result.evidence.map((e) => (
            <div key={e.evidenceId} className="text-xs bg-muted/40 rounded-lg p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{locatorText(e.locator)}</span>
                <span className="text-muted-foreground">
                  相关度 <span className="font-mono">{e.relevanceScore.toFixed(3)}</span>
                </span>
              </div>
              {e.excerpt && (
                <p className="text-foreground/90 leading-relaxed whitespace-pre-wrap line-clamp-6">{e.excerpt}</p>
              )}
              <div className="text-muted-foreground flex gap-3 flex-wrap">
                <span className="font-mono">资产版本 {e.assetVersionId.slice(0, 8)}</span>
                <span>ACL 决策 {e.aclDecisionId.slice(0, 8)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function EvidenceView({
  queries,
  loading,
  onQueried,
}: {
  queries: KnowledgeQueryView[];
  loading: boolean;
  onQueried?: () => void;
}) {
  const [expandedQuery, setExpandedQuery] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <RetrievalWorkbench onQueried={onQueried} />

      <div className="text-sm font-medium text-muted-foreground">历史检索记录</div>
      {loading ? (
        <div className="text-muted-foreground text-sm py-8 text-center">加载检索证据中…</div>
      ) : queries.length === 0 ? (
        <div className="text-muted-foreground text-sm py-8 text-center">
          暂无检索记录。发起一次知识查询后，这里会展示答案如何产生。
        </div>
      ) : (
        <div className="space-y-3">
          {queries.map((q) => {
            const expanded = expandedQuery === q.queryId;
            return (
              <div key={q.queryId} className="border rounded-lg p-4">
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
      )}
    </div>
  );
}
