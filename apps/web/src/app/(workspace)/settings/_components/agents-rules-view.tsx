"use client";

import { useState, useEffect } from "react";
import { ShieldAlert } from "lucide-react";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { fetchWithWorkspace } from "@/lib/api-client";

/**
 * AGENTS.md 只读视图
 *
 * 三域归属：Hermes Control Kernel（治理规则展示）
 * 安全约束：仅 OWNER 可在导航中访问；页面层仍需二次校验
 */
export function AgentsRulesView() {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchWithWorkspace("/api/agents-md")
      .then((r) => r.json())
      .then((data) => setContent(data?.data?.content ?? null))
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="max-w-3xl pb-10">
      <div className="mb-6 flex items-center gap-3">
        <div className="size-9 shrink-0 bg-danger/10 flex items-center justify-center rounded-xl">
          <ShieldAlert className="size-5 text-danger" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            AGENTS 规则查看
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            HermesClaw-v2 最高行为准则（AGENTS.md）— 所有 Agent
            与子系统的最终裁决依据
          </p>
        </div>
      </div>

      <div className="bg-warning/5 border border-warning/20 rounded-xl px-4 py-3 mb-6 flex items-start gap-2.5 text-xs text-warning">
        <ShieldAlert className="size-3.5 mt-0.5 shrink-0" />
        <span>
          本文档为只读视图。任何变更须通过 HEP 提案流程（第七章）并经人工审批后生效。
        </span>
      </div>

      <div className="bg-card border border-border rounded-2xl p-6 overflow-auto max-h-[calc(100vh-260px)]">
        {loading && (
          <p className="text-sm text-muted-foreground animate-pulse">
            加载 AGENTS.md 中…
          </p>
        )}
        {error && <p className="text-sm text-danger">加载失败：{error}</p>}
        {content && <MarkdownRenderer content={content} />}
      </div>
    </div>
  );
}
