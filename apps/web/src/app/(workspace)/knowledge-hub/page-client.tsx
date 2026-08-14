"use client";

/**
 * 知识证据中心页面（KB-2）
 *
 * 页面结构（KB-2 只实现后三者可用版本，前两者展示真实状态 + 禁用按钮）：
 * - Overview（概览，只读真实计数）
 * - Uploads & Connectors（占位：禁用，不得假上传）
 * - Assets（资产列表）
 * - Retrieval Evidence（检索证据）
 * - Evaluation & Releases（占位：禁用，KB-6 实现）
 * - Risk & Audit（审计回执）
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Search, ShieldCheck, Upload, BarChart3, Palette } from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/common/page-header";
import { apiClient } from "@/lib/api-client";
import { AssetsView } from "./_components/assets-view";
import { EvidenceView } from "./_components/evidence-view";
import { RiskAuditView } from "./_components/risk-audit-view";
import { BrandSystemView } from "./_components/brand-system-view";
import { EvaluationReleasesView } from "./_components/evaluation-releases-view";

type TabKey = "assets" | "brand" | "evidence" | "evaluation" | "audit";

const TABS: { key: TabKey; label: string; icon: typeof FileText }[] = [
  { key: "assets", label: "知识资产", icon: FileText },
  { key: "brand", label: "品牌系统", icon: Palette },
  { key: "evidence", label: "检索证据", icon: Search },
  { key: "evaluation", label: "评估与发布", icon: BarChart3 },
  { key: "audit", label: "风险与审计", icon: ShieldCheck },
];

export default function KnowledgeHubPageClient() {
  const [tab, setTab] = useState<TabKey>("assets");

  const { data: assetsData, isLoading: assetsLoading } = useQuery({
    queryKey: ["knowledge-assets"],
    queryFn: () => apiClient.getKnowledgeAssets(),
  });
  const { data: brandData, isLoading: brandLoading } = useQuery({
    queryKey: ["knowledge-brand"],
    queryFn: () => apiClient.getKnowledgeBrand(),
  });
  const { data: queriesData, isLoading: queriesLoading } = useQuery({
    queryKey: ["knowledge-queries"],
    queryFn: () => apiClient.getKnowledgeQueries(),
  });
  const { data: receiptsData, isLoading: receiptsLoading } = useQuery({
    queryKey: ["knowledge-receipts"],
    queryFn: () => apiClient.getKnowledgeReceipts(),
  });
  const { data: evalData, isLoading: evalLoading } = useQuery({
    queryKey: ["knowledge-evaluation"],
    queryFn: () => apiClient.getKnowledgeEvaluationReports(),
  });
  const { data: snapshotData, isLoading: snapshotLoading } = useQuery({
    queryKey: ["knowledge-index-snapshots"],
    queryFn: () => apiClient.getKnowledgeIndexSnapshots(),
  });

  const assets = assetsData?.assets ?? [];
  const brandAssets = brandData?.assets ?? [];
  const queries = queriesData?.queries ?? [];
  const receipts = receiptsData?.receipts ?? [];
  const evalReports = evalData?.reports ?? [];
  const snapshots = snapshotData?.snapshots ?? [];

  return (
    <div className="p-6">
      <PageHeader
        title="知识证据中心"
        description="企业知识如何被解析、授权、引用、评估并转化为可追责的 AI 行动。"
      />

      {/* 概览：真实计数，不展示营销式指标 */}
      <div className="grid grid-cols-3 gap-3 mb-6">
        <div className="border rounded-xl p-4">
          <div className="text-xs text-muted-foreground">知识资产</div>
          <div className="text-2xl font-semibold mt-1">{assets.length}</div>
        </div>
        <div className="border rounded-xl p-4">
          <div className="text-xs text-muted-foreground">检索查询</div>
          <div className="text-2xl font-semibold mt-1">{queries.length}</div>
        </div>
        <div className="border rounded-xl p-4">
          <div className="text-xs text-muted-foreground">生效中资产</div>
          <div className="text-2xl font-semibold mt-1">
            {assets.filter((a) => a.status === "active").length}
          </div>
        </div>
      </div>

      {/* 占位：上传与连接器（禁用，不得假上传；连接器同步 KB-5 已实现，入口在 tab 内） */}
      <div className="grid grid-cols-1 gap-3 mb-6">
        <div className="border border-dashed rounded-xl p-4 flex items-center gap-3 opacity-60">
          <Upload className="size-5 text-muted-foreground" />
          <div className="flex-1">
            <div className="text-sm font-medium">上传与连接器</div>
            <div className="text-xs text-muted-foreground">文件上传入口将在后续版本开放，当前不可用。</div>
          </div>
          <button type="button" disabled className="px-3 py-1.5 rounded-lg bg-muted text-muted-foreground text-xs cursor-not-allowed">
            暂不可用
          </button>
        </div>
      </div>

      {/* Tab 切换 */}
      <div className="flex gap-1 border-b mb-4">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={cn(
              "px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors",
              tab === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "assets" && <AssetsView assets={assets} loading={assetsLoading} />}
      {tab === "brand" && <BrandSystemView assets={brandAssets} loading={brandLoading} />}
      {tab === "evidence" && <EvidenceView queries={queries} loading={queriesLoading} />}
      {tab === "evaluation" && (
        <EvaluationReleasesView reports={evalReports} snapshots={snapshots} loading={evalLoading || snapshotLoading} />
      )}
      {tab === "audit" && <RiskAuditView receipts={receipts} loading={receiptsLoading} />}
    </div>
  );
}
