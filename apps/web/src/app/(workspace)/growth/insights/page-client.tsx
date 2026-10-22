"use client";

/**
 * 【复盘中心】（M5 / Prompt 7）
 *
 * 三大板块：
 *   1. 看板 —— Campaign 总览（指标/成本/归因链完整性）+ 六维对比 + 素材表现 + 下一轮一键创建
 *   2. 指标回流 —— CSV 列模板 + 粘贴导入（覆盖显式确认）+ DeterministicMock 同步
 *   3. 实验 —— 创建（变体圈选）/ 结论（胜出判定）/ 三分离复盘分区渲染
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Beaker, ChartColumnBig, Download, FileUp, FlaskConical, Loader2,
  Plus, RefreshCw, Send, Sparkles, Wand2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useUser } from "@/hooks/use-user";
import { RetrospectiveView } from "./_components/retrospective-view";
import type {
  AssetPerformanceResult, CampaignOverview, DimensionComparison, ProposeNextRoundResult,
} from "@/lib/server/content-factory/analytics-service";
import type { ImportMetricsResult } from "@/lib/server/content-factory/metrics-service";

type CampaignLite = {
  id: string;
  name: string;
  status: string;
  businessGoal: string;
};

type ExperimentRecord = {
  id: string;
  campaignId: string;
  hypothesis: string;
  primaryMetric: string;
  status: string;
  variants: Array<{
    id: string;
    name: string;
    dimension: string;
    value: string;
    sampleSize?: number | null;
  }>;
  winningVariantId: string | null;
  decisionReason: string | null;
  retrospective: unknown | null;
  createdAt: string;
};

type TabKey = "board" | "metrics" | "experiments";

const DIMENSION_LABELS: Record<string, string> = {
  template: "模板",
  creativeAngle: "创意角度",
  hook: "Hook 开头",
  channel: "渠道",
  locale: "语言",
  assetVersion: "素材版本",
};

const PRIMARY_METRICS = ["ctr", "completionRate", "engagements", "leads", "conversions", "revenue"];

const fmt = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: digits });
const pct = (v: number | null | undefined) =>
  v === null || v === undefined ? "—" : `${(v * 100).toFixed(2)}%`;

export default function GrowthInsightsClient() {
  const workspaceId = useUser((s) => s.workspaceId);
  const [campaigns, setCampaigns] = useState<CampaignLite[]>([]);
  const [campaignId, setCampaignId] = useState<string>("");
  const [tab, setTab] = useState<TabKey>("board");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 看板数据
  const [overview, setOverview] = useState<CampaignOverview | null>(null);
  const [dimensions, setDimensions] = useState<DimensionComparison[] | null>(null);
  const [assets, setAssets] = useState<AssetPerformanceResult | null>(null);

  // 指标回流
  const [csvText, setCsvText] = useState("");
  const [source, setSource] = useState("csv");
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [importResult, setImportResult] = useState<ImportMetricsResult | null>(null);
  const [template, setTemplate] = useState<{ columns: string[]; computedNote: string; exampleCsv: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // 实验
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [expandedExperiment, setExpandedExperiment] = useState<string | null>(null);
  const [hypothesis, setHypothesis] = useState("");
  const [primaryMetric, setPrimaryMetric] = useState("ctr");
  const [variantA, setVariantA] = useState({ dimension: "hook", value: "" });
  const [variantB, setVariantB] = useState({ dimension: "hook", value: "" });

  const api = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (!workspaceId) throw new Error("workspace 未就绪");
      const res = await fetch(path, {
        ...init,
        headers: {
          "x-workspace-id": workspaceId,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...init?.headers,
        },
      });
      const json = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!res.ok || json.success === false) {
        const detail = json.details ? `：${typeof json.details === "string" ? json.details : JSON.stringify(json.details)}` : "";
        throw new Error(`${json.error ?? `HTTP ${res.status}`}${detail}`);
      }
      return json.data as T;
    },
    [workspaceId],
  );

  const loadCampaigns = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ campaigns: CampaignLite[] }>("/api/growth/campaigns");
      setCampaigns(data.campaigns);
      setCampaignId((prev) => prev || data.campaigns[0]?.id || "");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api, workspaceId]);

  // async IIFE 边界包裹（M4 §2-2 惯例）：同步 setState 移出 effect 同步链，规避 set-state-in-effect
  useEffect(() => { void (async () => { await loadCampaigns() })(); }, [loadCampaigns]);

  const loadBoard = useCallback(async () => {
    if (!campaignId) return;
    setError(null);
    try {
      const [ov, dim, ast] = await Promise.all([
        api<CampaignOverview>(`/api/growth/campaigns/${encodeURIComponent(campaignId)}/analytics/overview`),
        api<DimensionComparison[]>(`/api/growth/campaigns/${encodeURIComponent(campaignId)}/analytics/dimensions`),
        api<AssetPerformanceResult>(`/api/growth/campaigns/${encodeURIComponent(campaignId)}/analytics/assets`),
      ]);
      setOverview(ov);
      setDimensions(dim);
      setAssets(ast);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api, campaignId]);

  const loadExperiments = useCallback(async () => {
    if (!campaignId) return;
    setError(null);
    try {
      const data = await api<{ experiments: ExperimentRecord[] }>(
        `/api/growth/campaigns/${encodeURIComponent(campaignId)}/experiments`,
      );
      setExperiments(data.experiments ?? []);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [api, campaignId]);

  useEffect(() => {
    void (async () => { await Promise.all([loadBoard(), loadExperiments()]) })();
  }, [loadBoard, loadExperiments]);

  useEffect(() => {
    if (tab === "metrics" && !template && workspaceId) {
      void api<{ columns: string[]; computedNote: string; exampleCsv: string }>(
        "/api/growth/factory/analytics/metrics/template",
      ).then(setTemplate).catch(() => undefined);
    }
  }, [tab, template, api, workspaceId]);

  const importCsv = useCallback(async () => {
    setBusy("import");
    setError(null);
    try {
      const result = await api<ImportMetricsResult>("/api/growth/factory/analytics/metrics/import", {
        method: "POST",
        body: JSON.stringify({ csvText, source: source || "csv", confirmOverwrite }),
      });
      setImportResult(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [api, csvText, source, confirmOverwrite]);

  const mockSync = useCallback(async () => {
    setBusy("mock");
    setError(null);
    try {
      const result = await api<ImportMetricsResult>("/api/growth/factory/analytics/metrics/mock-sync", {
        method: "POST",
        body: JSON.stringify({ campaignId, confirmOverwrite }),
      });
      setImportResult(result);
      void loadBoard();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [api, campaignId, confirmOverwrite, loadBoard]);

  const createExperiment = useCallback(async () => {
    setBusy("create-exp");
    setError(null);
    try {
      await api(`/api/growth/campaigns/${encodeURIComponent(campaignId)}/experiments`, {
        method: "POST",
        body: JSON.stringify({
          campaignId,
          hypothesis,
          primaryMetric,
          variants: [
            { id: "A", name: `变体 A（${DIMENSION_LABELS[variantA.dimension] ?? variantA.dimension}=${variantA.value}）`, dimension: variantA.dimension, value: variantA.value },
            { id: "B", name: `变体 B（${DIMENSION_LABELS[variantB.dimension] ?? variantB.dimension}=${variantB.value}）`, dimension: variantB.dimension, value: variantB.value },
          ],
        }),
      });
      setHypothesis("");
      setVariantA({ dimension: "hook", value: "" });
      setVariantB({ dimension: "hook", value: "" });
      void loadExperiments();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [api, campaignId, hypothesis, primaryMetric, variantA, variantB, loadExperiments]);

  const concludeExperiment = useCallback(async (experimentId: string) => {
    setBusy(`conclude-${experimentId}`);
    setError(null);
    try {
      await api(`/api/growth/experiments/${encodeURIComponent(experimentId)}/conclude`, {
        method: "POST",
        body: JSON.stringify({ experimentId }),
      });
      setExpandedExperiment(experimentId);
      void loadExperiments();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [api, loadExperiments]);

  const proposeNextRound = useCallback(async () => {
    setBusy("next-round");
    setError(null);
    try {
      const result = await api<ProposeNextRoundResult>(
        `/api/growth/campaigns/${encodeURIComponent(campaignId)}/next-round`,
        { method: "POST", body: JSON.stringify({}) },
      );
      const briefCount = result.briefs?.length ?? 0;
      setError(null);
      window.alert(
        `下一轮已创建：「${result.nextCampaign.name}」（PLANNED，待人工确认）\n复盘信号已注入 Brief 派发（状态 ${result.briefsStatus}，${briefCount} 份 Brief）。`,
      );
      void loadCampaigns();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [api, campaignId, loadCampaigns]);

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === campaignId),
    [campaigns, campaignId],
  );

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-4 py-6">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FlaskConical className="size-5 text-brand" />
          <h1 className="text-lg font-semibold">复盘中心</h1>
          <span className="text-xs text-muted-foreground">数据回流 · 实验 · 三分离复盘 · 下一轮建议</span>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            className="h-8 max-w-56 rounded-md border border-border bg-card px-2 text-xs"
          >
            {campaigns.length === 0 && <option value="">（暂无战役）</option>}
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>{c.name}（{c.status}）</option>
            ))}
          </select>
          <Button variant="outline" size="sm" onClick={() => { void loadBoard(); void loadExperiments(); }}>
            {loading ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RefreshCw className="mr-1 size-4" />} 刷新
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-4 flex gap-1 rounded-lg border border-border bg-card p-1 text-xs">
        {([
          ["board", "看板", ChartColumnBig],
          ["metrics", "指标回流", FileUp],
          ["experiments", "实验", Beaker],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cn(
              "flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
              tab === key ? "bg-accent font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" /> {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-4 rounded-lg border border-danger/30 bg-danger/5 p-3 text-xs text-danger">{error}</div>
      )}

      {!campaignId ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center text-sm text-muted-foreground">
          <FlaskConical className="size-8" />
          <p className="mt-3">暂无战役可选——请先在「项目管理」创建战役并完成发布。</p>
        </div>
      ) : tab === "board" ? (
        <BoardTab
          campaignName={selectedCampaign?.name ?? ""}
          overview={overview}
          dimensions={dimensions}
          assets={assets}
          onNextRound={() => void proposeNextRound()}
          nextRoundBusy={busy === "next-round"}
          onRefresh={() => void loadBoard()}
        />
      ) : tab === "metrics" ? (
        <MetricsTab
          template={template}
          csvText={csvText}
          setCsvText={setCsvText}
          source={source}
          setSource={setSource}
          confirmOverwrite={confirmOverwrite}
          setConfirmOverwrite={setConfirmOverwrite}
          importResult={importResult}
          onImport={() => void importCsv()}
          importBusy={busy === "import"}
          onMockSync={() => void mockSync()}
          mockBusy={busy === "mock"}
          onDownloadTemplate={() => {
            if (!template) return;
            const blob = new Blob([template.exampleCsv], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "metrics-import-template.csv";
            a.click();
            URL.revokeObjectURL(url);
          }}
        />
      ) : (
        <ExperimentsTab
          experiments={experiments}
          expandedId={expandedExperiment}
          setExpandedId={setExpandedExperiment}
          onConclude={concludeExperiment}
          busyKey={busy}
          createForm={{
            hypothesis, setHypothesis,
            primaryMetric, setPrimaryMetric,
            variantA, setVariantA,
            variantB, setVariantB,
            onSubmit: () => void createExperiment(),
            busy: busy === "create-exp",
          }}
        />
      )}
    </div>
  );
}

// ==============================
// 看板 Tab
// ==============================

function BoardTab({
  campaignName,
  overview,
  dimensions,
  assets,
  onNextRound,
  nextRoundBusy,
  onRefresh,
}: {
  campaignName: string;
  overview: CampaignOverview | null;
  dimensions: DimensionComparison[] | null;
  assets: AssetPerformanceResult | null;
  onNextRound: () => void;
  nextRoundBusy: boolean;
  onRefresh: () => void;
}) {
  if (!overview) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" /> 加载看板…
      </div>
    );
  }
  const m = overview.metrics;
  return (
    <div className="mt-4 space-y-5 overflow-y-auto pb-6">
      {/* KPI */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="曝光" value={fmt(m.totals.impressions)} sub={`指标行 ${m.rows}`} />
        <Kpi label="整体 CTR" value={pct(m.overallCtr)} sub={`点击 ${fmt(m.totals.clicks)}`} />
        <Kpi label="平均完播率" value={pct(m.meanCompletionRate)} sub={`3s 留存 ${pct(m.meanWatch3sRate)}`} />
        <Kpi
          label="归因链完整"
          value={`${m.attributionChainComplete.complete}/${m.attributionChainComplete.total}`}
          sub={m.attributionChainComplete.complete < m.attributionChainComplete.total ? "存在断链，实验圈选覆盖面有限" : "全部完整"}
        />
        <Kpi label="互动" value={fmt(m.totals.engagements)} sub={`线索 ${fmt(m.totals.leads)} · 转化 ${fmt(m.totals.conversions)}`} />
        <Kpi label="收入" value={fmt(m.totals.revenue, 2)} sub={`${overview.campaign.businessGoal}`} />
        <Kpi label="生成成本" value={`$${fmt(overview.cost.actual, 2)}`} sub={`预估 $${fmt(overview.cost.estimate, 2)} · ${overview.cost.jobCount} 任务`} />
        <Kpi label="素材引用" value={fmt(overview.assets.referencedCount)} sub={`发布任务 ${overview.tasks.total}`} />
      </section>

      {/* 六维对比 */}
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ChartColumnBig className="size-4 text-brand" /> 六维归因对比
          </div>
          <Button variant="ghost" size="sm" onClick={onRefresh}><RefreshCw className="mr-1 size-3.5" /> 刷新</Button>
        </div>
        {(!dimensions || dimensions.every((d) => d.groups.length === 0)) ? (
          <p className="text-xs text-muted-foreground">暂无归因数据——先在「指标回流」导入或同步指标。</p>
        ) : (
          <div className="space-y-4">
            {dimensions.map((d) => (
              d.groups.length > 0 && (
                <div key={d.dimension}>
                  <div className="mb-1.5 text-xs font-semibold">{DIMENSION_LABELS[d.dimension] ?? d.dimension}</div>
                  <div className="space-y-1.5">
                    {d.groups.map((g) => (
                      <div key={g.value} className="flex items-center gap-2 text-xs">
                        <span className="w-32 shrink-0 truncate" title={g.value}>{g.value}</span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-brand"
                            style={{
                              width: `${Math.min(100, ((g.ctr ?? 0) / Math.max(...d.groups.map((x) => x.ctr ?? 0), 0.0001)) * 100)}%`,
                            }}
                          />
                        </div>
                        <span className="w-40 shrink-0 text-right text-muted-foreground">
                          CTR {pct(g.ctr)} · 曝光 {fmt(g.impressions)} · n={g.rows}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )
            ))}
          </div>
        )}
      </section>

      {/* 素材表现 */}
      {assets && (
        <section className="rounded-lg border border-border bg-card p-4">
          <div className="mb-3 text-sm font-medium">素材表现（按 CTR 排名）</div>
          <p className="mb-2 text-xs text-muted-foreground">{assets.note}</p>
          {assets.ranked.length === 0 ? (
            <p className="text-xs text-muted-foreground">暂无素材指标。</p>
          ) : (
            <div className="space-y-1.5">
              {assets.ranked.slice(0, 8).map((row, i) => (
                <div key={row.assetId} className="flex items-center gap-2 text-xs">
                  <span className="w-6 shrink-0 text-muted-foreground">#{i + 1}</span>
                  <span className="flex-1 truncate font-mono text-[10px] text-muted-foreground">{row.assetId}</span>
                  <span className="text-muted-foreground">CTR {pct(row.ctr)} · 曝光 {fmt(row.impressions)} · 转化 {fmt(row.conversions)}</span>
                </div>
              ))}
            </div>
          )}
          {assets.best && assets.worst && assets.best.assetId !== assets.worst.assetId && (
            <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded border border-emerald-500/30 bg-emerald-500/5 p-2">
                最优 <span className="font-mono text-[10px]">{assets.best.assetId}</span>
                {assets.best.possibleCauses.creativeAngles.length > 0 && (
                  <div className="mt-1 text-muted-foreground">角度：{assets.best.possibleCauses.creativeAngles.join(" / ")}</div>
                )}
              </div>
              <div className="rounded border border-rose-500/30 bg-rose-500/5 p-2">
                最弱 <span className="font-mono text-[10px]">{assets.worst.assetId}</span>
                {assets.worst.possibleCauses.hooks.length > 0 && (
                  <div className="mt-1 text-muted-foreground">Hook：{assets.worst.possibleCauses.hooks.join(" / ")}</div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 下一轮 */}
      <section className="rounded-lg border border-brand/30 bg-brand/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-medium"><Wand2 className="size-4 text-brand" /> 下一轮建议</div>
            <p className="mt-1 text-xs text-muted-foreground">
              从「{campaignName}」复盘信号一键创建下一轮：复制战役上下文 → PLANNED → 信号注入 Brief 派发（进人工确认流，不自动生产）。
            </p>
          </div>
          <Button size="sm" onClick={onNextRound} disabled={nextRoundBusy}>
            {nextRoundBusy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Send className="mr-1 size-4" />} 创建下一轮
          </Button>
        </div>
      </section>
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      {sub && <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

// ==============================
// 指标回流 Tab
// ==============================

function MetricsTab({
  template, csvText, setCsvText, source, setSource, confirmOverwrite, setConfirmOverwrite,
  importResult, onImport, importBusy, onMockSync, mockBusy, onDownloadTemplate,
}: {
  template: { columns: string[]; computedNote: string; exampleCsv: string } | null;
  csvText: string;
  setCsvText: (v: string) => void;
  source: string;
  setSource: (v: string) => void;
  confirmOverwrite: boolean;
  setConfirmOverwrite: (v: boolean) => void;
  importResult: ImportMetricsResult | null;
  onImport: () => void;
  importBusy: boolean;
  onMockSync: () => void;
  mockBusy: boolean;
  onDownloadTemplate: () => void;
}) {
  return (
    <div className="mt-4 space-y-4 overflow-y-auto pb-6">
      {/* 模板 */}
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium"><FileUp className="size-4 text-brand" /> CSV 列模板</div>
          <Button variant="outline" size="sm" onClick={onDownloadTemplate} disabled={!template}>
            <Download className="mr-1 size-3.5" /> 下载示例
          </Button>
        </div>
        {template ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {template.columns.map((col) => (
                <span key={col} className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px]">{col}</span>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{template.computedNote}</p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">加载模板…</p>
        )}
      </section>

      {/* 导入 */}
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="mb-2 text-sm font-medium">CSV 导入（逐行校验 + 覆盖显式确认）</div>
        <textarea
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          rows={7}
          spellCheck={false}
          placeholder="publishTaskId,metricDate,source,impressions,...\n（可直接粘贴渠道导出，或下载示例后编辑）"
          className="w-full rounded-md border border-border bg-background p-2 font-mono text-[11px]"
        />
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5">
            source
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="h-7 w-28 rounded border border-border bg-background px-2"
              placeholder="csv"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={confirmOverwrite} onChange={(e) => setConfirmOverwrite(e.target.checked)} />
            确认覆盖已有指标（唯一键：任务+日期+来源）
          </label>
          <Button size="sm" onClick={onImport} disabled={importBusy || !csvText.trim()}>
            {importBusy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <FileUp className="mr-1 size-4" />} 导入
          </Button>
        </div>
      </section>

      {/* Mock 同步 */}
      <section className="rounded-lg border border-dashed border-border bg-card/50 p-4">
        <div className="mb-1 flex items-center gap-2 text-sm font-medium"><Sparkles className="size-4 text-brand" /> DeterministicMock 同步</div>
        <p className="mb-2 text-xs text-muted-foreground">
          对当前战役全部 PUBLISHED 任务按确定性种子生成指标（同一任务+日期结果恒定），用于联调与 E2E 主路径。
        </p>
        <Button variant="outline" size="sm" onClick={onMockSync} disabled={mockBusy}>
          {mockBusy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <RefreshCw className="mr-1 size-4" />} 同步 Mock 指标
        </Button>
      </section>

      {/* 导入结果 */}
      {importResult && (
        <section className="rounded-lg border border-border bg-card p-4 text-xs">
          <div className="mb-2 text-sm font-medium">导入结果</div>
          <div className="flex flex-wrap gap-3">
            <span>总行 {importResult.totalRows}</span>
            <span className="text-emerald-600 dark:text-emerald-400">新增 {importResult.imported}</span>
            <span className="text-amber-600 dark:text-amber-400">覆盖 {importResult.overwritten}</span>
            <span className="text-rose-600 dark:text-rose-400">失败 {importResult.failed}</span>
          </div>
          {importResult.errors.length > 0 && (
            <ul className="mt-2 space-y-1">
              {importResult.errors.slice(0, 10).map((err, i) => (
                <li key={i} className="rounded border border-rose-500/30 bg-rose-500/5 px-2 py-1 text-[11px]">
                  第 {err.row} 行 · {err.code} · {err.message}
                </li>
              ))}
              {importResult.errors.length > 10 && (
                <li className="text-muted-foreground">…另有 {importResult.errors.length - 10} 条错误</li>
              )}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

// ==============================
// 实验 Tab
// ==============================

function ExperimentsTab({
  experiments, expandedId, setExpandedId, onConclude, busyKey, createForm,
}: {
  experiments: ExperimentRecord[];
  expandedId: string | null;
  setExpandedId: (id: string | null) => void;
  onConclude: (id: string) => void;
  busyKey: string | null;
  createForm: {
    hypothesis: string;
    setHypothesis: (v: string) => void;
    primaryMetric: string;
    setPrimaryMetric: (v: string) => void;
    variantA: { dimension: string; value: string };
    setVariantA: (v: { dimension: string; value: string }) => void;
    variantB: { dimension: string; value: string };
    setVariantB: (v: { dimension: string; value: string }) => void;
    onSubmit: () => void;
    busy: boolean;
  };
}) {
  return (
    <div className="mt-4 space-y-4 overflow-y-auto pb-6">
      {/* 创建实验 */}
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="mb-2 flex items-center gap-2 text-sm font-medium"><Plus className="size-4 text-brand" /> 创建实验（变体按归因自动圈选，互斥校验）</div>
        <textarea
          value={createForm.hypothesis}
          onChange={(e) => createForm.setHypothesis(e.target.value)}
          rows={2}
          placeholder="假设：换用「数据冲击」型 Hook 能显著提升 CTR"
          className="w-full rounded-md border border-border bg-background p-2 text-xs"
        />
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {[createForm.variantA, createForm.variantB].map((v, i) => (
            <div key={i} className="flex items-center gap-1.5 text-xs">
              <span className="shrink-0 text-muted-foreground">变体 {i === 0 ? "A" : "B"}</span>
              <select
                value={v.dimension}
                onChange={(e) => (i === 0
                  ? createForm.setVariantA({ ...v, dimension: e.target.value })
                  : createForm.setVariantB({ ...v, dimension: e.target.value }))}
                className="h-7 rounded border border-border bg-background px-1"
              >
                {Object.entries(DIMENSION_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
              <input
                value={v.value}
                onChange={(e) => (i === 0
                  ? createForm.setVariantA({ ...v, value: e.target.value })
                  : createForm.setVariantB({ ...v, value: e.target.value }))}
                placeholder="维度取值（与归因快照一致）"
                className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2"
              />
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5">
            主指标
            <select
              value={createForm.primaryMetric}
              onChange={(e) => createForm.setPrimaryMetric(e.target.value)}
              className="h-7 rounded border border-border bg-background px-1"
            >
              {PRIMARY_METRICS.map((metric) => <option key={metric} value={metric}>{metric}</option>)}
            </select>
          </label>
          <Button size="sm" onClick={createForm.onSubmit} disabled={createForm.busy || !createForm.hypothesis.trim() || !createForm.variantA.value.trim() || !createForm.variantB.value.trim()}>
            {createForm.busy ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Plus className="mr-1 size-4" />} 创建
          </Button>
        </div>
      </section>

      {/* 实验列表 */}
      {experiments.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无实验——创建实验后发布任务会按归因圈选进变体。</p>
      ) : (
        experiments.map((exp) => (
          <section key={exp.id} className="rounded-lg border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Beaker className="size-4 text-brand" /> {exp.hypothesis}
              </div>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10px]",
                  exp.status === "CONCLUDED"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
                )}
              >
                {exp.status === "CONCLUDED" ? "已结论" : "进行中"}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
              <span className="rounded border border-border bg-muted px-1.5 py-0.5">主指标 {exp.primaryMetric}</span>
              {exp.variants.map((variant) => (
                <span
                  key={variant.id}
                  className={cn(
                    "rounded border px-1.5 py-0.5",
                    exp.winningVariantId === variant.id
                      ? "border-emerald-500/40 bg-emerald-500/10 font-semibold"
                      : "border-border bg-muted",
                  )}
                >
                  {variant.id}（{DIMENSION_LABELS[variant.dimension] ?? variant.dimension}={variant.value}）
                  {variant.sampleSize != null && <span className="ml-1 text-muted-foreground">n={variant.sampleSize}</span>}
                  {exp.winningVariantId === variant.id && " 🏆"}
                </span>
              ))}
            </div>
            {exp.decisionReason && (
              <p className="mt-2 rounded border border-border bg-muted/50 p-2 text-[11px] leading-relaxed text-muted-foreground">
                {exp.decisionReason}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              {exp.status === "DRAFT" && (
                <Button size="sm" onClick={() => onConclude(exp.id)} disabled={busyKey === `conclude-${exp.id}`}>
                  {busyKey === `conclude-${exp.id}` ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Beaker className="mr-1 size-4" />} 结论
                </Button>
              )}
              {exp.retrospective != null && (
                <Button variant="outline" size="sm" onClick={() => setExpandedId(expandedId === exp.id ? null : exp.id)}>
                  {expandedId === exp.id ? "收起复盘" : "查看三分离复盘"}
                </Button>
              )}
            </div>
            {expandedId === exp.id && exp.retrospective != null && (
              <div className="mt-3">
                <RetrospectiveView retrospective={exp.retrospective as never} />
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}
