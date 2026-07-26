"use client";

import { useState, useEffect } from "react";
import { ShieldAlert, FileText, ExternalLink } from "lucide-react";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { fetchWithWorkspace } from "@/lib/api-client";

/**
 * AGENTS.md 只读视图
 *
 * 三域归属：Hermes Control Kernel（治理规则展示）
 * 安全约束：仅 OWNER 可在导航中访问；页面层仍需二次校验
 *
 * MVP 简化说明：
 * - /api/agents-md 已 DEPRECATED，不再返回 AGENTS.md 全文（防止机密泄露）。
 * - 页面改为引导用户通过 Git 查看 AGENTS.md 物理文件。
 * - AGENTS.md 物理文件保护由 restricted-blocklist.ts 三重拦截保证：
 *   RESTRICTED_GOVERNANCE_FILES + FORBIDDEN_PATH_PATTERNS + isGovernanceFile()。
 * - 待 ContextBroker 落地后，恢复 OWNER 通过 RBAC + 审计读取全文的能力。
 */
export function AgentsRulesView() {
  const [content, setContent] = useState<string | null>(null);
  const [deprecated, setDeprecated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchWithWorkspace("/api/agents-md")
      .then((r) => r.json())
      .then((data) => {
        if (data?.data?.deprecated) {
          setDeprecated(true);
        }
        setContent(data?.data?.content ?? null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="max-w-3xl pb-10">
      <div className="mb-6 flex items-center gap-3">
        <div className="size-9 shrink-0 bg-danger/10 flex items-center justify-center rounded-lg">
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

      <div className="bg-warning/5 border border-warning/20 rounded-lg px-4 py-3 mb-6 flex items-start gap-2.5 text-xs text-warning">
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
        {deprecated && !content && !loading && !error && (
          <div className="flex flex-col items-center justify-center py-12 gap-4 text-center">
            <div className="size-12 shrink-0 bg-muted/50 flex items-center justify-center rounded-xl">
              <FileText className="size-6 text-muted-foreground" />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-foreground">
                AGENTS.md 已改为通过版本控制查看
              </p>
              <p className="text-xs text-muted-foreground max-w-md">
                为防止治理规则通过应用层泄露，AGENTS.md 全文 API 已下线。
                文件物理保护由 restricted-blocklist 三重拦截保证，对话输出由
                System Prompt 注入 + 输出脱敏过滤层双重防御。
              </p>
            </div>
            <a
              href="https://github.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs text-brand hover:underline"
            >
              请通过 Git 查看 AGENTS.md
              <ExternalLink className="size-3" />
            </a>
            <p className="text-[10px] text-muted-foreground/60">
              变更须通过 HEP 提案流程并经人工审批后生效
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
