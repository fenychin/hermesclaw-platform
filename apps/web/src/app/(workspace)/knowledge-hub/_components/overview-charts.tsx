"use client";

/**
 * 知识中心统计看板（P3 图表化）
 *
 * 数据源：GET /api/knowledge/stats（store.getStats 只读聚合）。
 * 图表范式对齐 dashboard/_components（recharts + CSS 变量配色 + 空态占位）。
 * 真实数据，无营销式指标。
 */
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  LineChart,
  Line,
} from "recharts";

export interface KnowledgeStatsData {
  totals: { assets: number; queries: number; active: number; indexedCoverage: number };
  byKind: Array<{ name: string; value: number }>;
  byStatus: Array<{ name: string; value: number }>;
  bySensitivity: Array<{ name: string; value: number }>;
  byDomain: Array<{ name: string; value: number }>;
  ingestTrend: Array<{ date: string; count: number }>;
  queryTrend: Array<{ date: string; count: number }>;
  vector: { available: boolean; modelVersion: string };
}

const VIZ_FALLBACK = ["#7c5cff", "#22c55e", "#f59e0b", "#3b82f6", "#ec4899", "#14b8a6", "#f97316", "#8b5cf6", "#64748b"];

const TOOLTIP_STYLE = {
  backgroundColor: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: "8px",
  color: "var(--foreground)",
  fontSize: "12px",
} as const;

const KIND_LABEL: Record<string, string> = {
  document: "文档",
  image: "图像",
  video: "视频",
  audio: "音频",
  brand_design_system: "品牌系统",
  design_tokens: "Design Token",
  brand_component_doc: "组件文档",
};

const SENSITIVITY_LABEL: Record<string, string> = {
  public: "公开",
  internal: "内部",
  confidential: "机密",
  restricted: "受限",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  scanning: "扫描中",
  parsed: "已解析",
  indexed: "已索引",
  evaluated: "已评估",
  approved: "已批准",
  active: "生效中",
  deprecated: "已废弃",
  revoked: "已撤销",
  quarantined: "已隔离",
  failed: "失败",
};

function vizColor(index: number): string {
  if (typeof window === "undefined") return VIZ_FALLBACK[index % VIZ_FALLBACK.length];
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--viz-${(index % 9) + 1}`).trim();
  return v || VIZ_FALLBACK[index % VIZ_FALLBACK.length];
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="h-[200px] flex items-center justify-center text-muted-foreground text-xs">{text}</div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border rounded-lg p-4">
      <div className="text-xs font-medium text-muted-foreground mb-2">{title}</div>
      {children}
    </div>
  );
}

export function OverviewCharts({ stats }: { stats: KnowledgeStatsData | undefined }) {
  if (!stats) {
    return (
      <div className="grid grid-cols-2 gap-3">
        <Panel title="资产分布"><EmptyHint text="加载统计数据中…" /></Panel>
        <Panel title="入库 / 查询趋势"><EmptyHint text="加载统计数据中…" /></Panel>
      </div>
    );
  }

  const kindData = stats.byKind.map((d) => ({ ...d, label: KIND_LABEL[d.name] ?? d.name }));
  const statusData = stats.byStatus.map((d) => ({ ...d, label: STATUS_LABEL[d.name] ?? d.name }));
  const domainData = stats.byDomain.slice(0, 8).map((d) => ({ name: d.name, value: d.value }));
  const trendData = stats.ingestTrend.map((d, i) => ({
    date: d.date.slice(5),
    入库: d.count,
    查询: stats.queryTrend[i]?.count ?? 0,
  }));
  const hasTrend = trendData.some((d) => d.入库 > 0 || d.查询 > 0);

  return (
    <div className="grid grid-cols-2 gap-3">
      <Panel title="资产类型分布">
        {kindData.length === 0 ? (
          <EmptyHint text="暂无资产" />
        ) : (
          <div className="w-full h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={kindData} cx="50%" cy="50%" innerRadius={55} outerRadius={78} paddingAngle={3} dataKey="value" nameKey="label">
                  {kindData.map((_, i) => (
                    <Cell key={`k-${i}`} fill={vizColor(i)} />
                  ))}
                </Pie>
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      <Panel title="入库 / 查询趋势（近 14 天）">
        {!hasTrend ? (
          <EmptyHint text="近 14 天暂无入库与查询" />
        ) : (
          <div className="w-full h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendData} margin={{ top: 8, right: 12, bottom: 0, left: -20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                <Line type="monotone" dataKey="入库" stroke={vizColor(0)} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="查询" stroke={vizColor(3)} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      <Panel title="生命周期状态分布">
        {statusData.length === 0 ? (
          <EmptyHint text="暂无资产" />
        ) : (
          <div className="w-full h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={statusData} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 30 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <YAxis type="category" dataKey="label" width={58} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                  {statusData.map((_, i) => (
                    <Cell key={`s-${i}`} fill={vizColor(i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      <Panel title="业务域分布（Top 8）">
        {domainData.length === 0 ? (
          <EmptyHint text="暂无资产" />
        ) : (
          <div className="w-full h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={domainData} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <YAxis type="category" dataKey="name" width={80} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Bar dataKey="value" radius={[0, 4, 4, 0]} fill={vizColor(1)} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>
    </div>
  );
}

export { SENSITIVITY_LABEL };
