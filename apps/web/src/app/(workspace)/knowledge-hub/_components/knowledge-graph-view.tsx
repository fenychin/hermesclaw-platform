"use client";

/**
 * 知识图谱视图（P3 视觉化）
 *
 * 2D Canvas 力导向布局：资产节点（半径 ∝ chunk 数）+ 业务域枢纽节点；
 * 边 = 归属（资产→域）+ 共被引（同 query 命中多资产）。
 * 交互：hover 高亮 + 提示；点击节点 → 详情卡（资产状态/域/chunk 数 或 域资产数）。
 * 配色复用 globals.css 的 --viz-1~9 数据可视化色板（按业务域稳定哈希取色）。
 * 节点上限 150（超限按 weight 截断，与行业图谱 500 上限同款防爆渲染策略）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import type { KnowledgeGraphNode, KnowledgeGraphEdge } from "@/lib/knowledge-types";

const MAX_NODES = 150;
const VIZ_FALLBACK = ["#7c5cff", "#22c55e", "#f59e0b", "#3b82f6", "#ec4899", "#14b8a6", "#f97316", "#8b5cf6", "#64748b"];

interface SimNode {
  id: string;
  label: string;
  type: "asset" | "domain";
  domain: string;
  status?: string;
  weight: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

function domainColor(domain: string): string {
  let h = 0;
  for (let i = 0; i < domain.length; i++) h = (h * 31 + domain.charCodeAt(i)) >>> 0;
  if (typeof window !== "undefined") {
    const v = getComputedStyle(document.documentElement).getPropertyValue(`--viz-${(h % 9) + 1}`).trim();
    if (v) return v;
  }
  return VIZ_FALLBACK[h % VIZ_FALLBACK.length];
}

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿", scanning: "扫描中", parsed: "已解析", indexed: "已索引",
  evaluated: "已评估", approved: "已批准", active: "生效中", deprecated: "已废弃",
  revoked: "已撤销", quarantined: "已隔离", failed: "失败",
};

export function KnowledgeGraphView() {
  const { data, isLoading } = useQuery({
    queryKey: ["knowledge-graph"],
    queryFn: () => apiClient.getKnowledgeGraph(),
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const [hovered, setHovered] = useState<SimNode | null>(null);
  const [selected, setSelected] = useState<SimNode | null>(null);
  const hoveredRef = useRef<SimNode | null>(null);

  const { nodes: rawNodes, edges: rawEdges } = useMemo(() => {
    const nodes = data?.nodes ?? [];
    const edges = data?.edges ?? [];
    // 超限截断：保留全部域枢纽，资产按 weight 降序截断，丢弃孤悬边
    const assets = nodes.filter((n) => n.type === "asset").sort((a, b) => b.weight - a.weight);
    const domains = nodes.filter((n) => n.type === "domain");
    const keptAssets = assets.slice(0, MAX_NODES - domains.length);
    const keptIds = new Set([...keptAssets.map((n) => n.id), ...domains.map((n) => n.id)]);
    return {
      nodes: [...domains, ...keptAssets] as KnowledgeGraphNode[],
      edges: edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target)) as KnowledgeGraphEdge[],
    };
  }, [data]);

  // 力导向模拟 + 渲染循环
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const width = container.clientWidth;
    const height = 480;
    const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // 初始化：域枢纽外圈均布，资产按域聚在枢纽附近
    const domainList = [...new Set(rawNodes.filter((n) => n.type === "domain").map((n) => n.domain ?? "general"))];
    const domainAngle = new Map<string, number>();
    domainList.forEach((d, i) => domainAngle.set(d, (2 * Math.PI * i) / Math.max(1, domainList.length)));
    const domainCenter = new Map<string, { x: number; y: number }>();
    for (const [d, angle] of domainAngle) {
      domainCenter.set(d, { x: width / 2 + Math.cos(angle) * width * 0.3, y: height / 2 + Math.sin(angle) * height * 0.32 });
    }

    const simNodes: SimNode[] = rawNodes.map((n) => {
      const domain = n.domain ?? "general";
      const c = domainCenter.get(domain) ?? { x: width / 2, y: height / 2 };
      const angle = Math.random() * 2 * Math.PI;
      const r = n.type === "domain" ? 14 : 5 + Math.min(10, Math.sqrt(n.weight) * 1.6);
      return {
        id: n.id,
        label: n.label,
        type: n.type,
        domain,
        status: n.status,
        weight: n.weight,
        x: n.type === "domain" ? c.x : c.x + Math.cos(angle) * 40,
        y: n.type === "domain" ? c.y : c.y + Math.sin(angle) * 40,
        vx: 0,
        vy: 0,
        r,
      };
    });
    simNodesRef.current = simNodes;
    const byId = new Map(simNodes.map((n) => [n.id, n]));
    const simEdges = rawEdges
      .map((e) => ({ source: byId.get(e.source), target: byId.get(e.target), type: e.type as "domain" | "citation" }))
      .filter((e) => e.source && e.target)
      .map((e) => ({ source: e.source as SimNode, target: e.target as SimNode, type: e.type }));

    let alpha = 1;
    let raf = 0;
    let tick = 0;

    const step = () => {
      // 斥力（O(n²)，n ≤ 150 可接受）+ 弹簧 + 向心
      for (let i = 0; i < simNodes.length; i++) {
        const a = simNodes[i];
        for (let j = i + 1; j < simNodes.length; j++) {
          const b = simNodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dist2 = dx * dx + dy * dy;
          if (dist2 < 1) { dx = (Math.random() - 0.5); dy = (Math.random() - 0.5); dist2 = 1; }
          const dist = Math.sqrt(dist2);
          const repulse = (a.type === "domain" || b.type === "domain" ? 2400 : 1200) / dist2;
          const fx = (dx / dist) * repulse;
          const fy = (dy / dist) * repulse;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
      }
      for (const e of simEdges) {
        const dx = e.target.x - e.source.x;
        const dy = e.target.y - e.source.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const rest = e.type === "domain" ? 110 : 70;
        const k = (dist - rest) * (e.type === "domain" ? 0.02 : 0.035);
        const fx = (dx / dist) * k;
        const fy = (dy / dist) * k;
        e.source.vx += fx; e.source.vy += fy;
        e.target.vx -= fx; e.target.vy -= fy;
      }
      for (const n of simNodes) {
        n.vx += (width / 2 - n.x) * 0.004;
        n.vy += (height / 2 - n.y) * 0.006;
        n.vx *= 0.82; n.vy *= 0.82;
        n.x += Math.max(-24, Math.min(24, n.vx * alpha));
        n.y += Math.max(-24, Math.min(24, n.vy * alpha));
        n.x = Math.max(n.r + 4, Math.min(width - n.r - 4, n.x));
        n.y = Math.max(n.r + 4, Math.min(height - n.r - 4, n.y));
      }
      alpha *= 0.985;
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const hoveredId = hoveredRef.current?.id;
      // 邻接高亮集合
      const neighbors = new Set<string>();
      if (hoveredId) {
        for (const e of simEdges) {
          if (e.source.id === hoveredId) neighbors.add(e.target.id);
          if (e.target.id === hoveredId) neighbors.add(e.source.id);
        }
      }
      // 边
      for (const e of simEdges) {
        const dim = hoveredId && e.source.id !== hoveredId && e.target.id !== hoveredId && !neighbors.has(e.source.id) && !neighbors.has(e.target.id);
        ctx.strokeStyle = dim ? "rgba(128,128,128,0.08)" : e.type === "citation" ? "rgba(124,92,255,0.4)" : "rgba(128,128,128,0.25)";
        ctx.lineWidth = e.type === "citation" ? 1.4 : 1;
        if (e.type === "citation" && !dim) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(e.source.x, e.source.y);
        ctx.lineTo(e.target.x, e.target.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // 节点
      for (const n of simNodes) {
        const dim = hoveredId && n.id !== hoveredId && !neighbors.has(n.id);
        ctx.globalAlpha = dim ? 0.25 : 1;
        if (n.type === "domain") {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.r, 0, 2 * Math.PI);
          ctx.fillStyle = `${domainColor(n.domain)}26`;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = domainColor(n.domain);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.r, 0, 2 * Math.PI);
          ctx.fillStyle = domainColor(n.domain);
          ctx.fill();
          if (n.id === hoveredId) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = "var(--foreground, #111)";
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
        if (n.type === "domain" || n.id === hoveredId) {
          ctx.font = `${n.type === "domain" ? "600 " : ""}11px ui-sans-serif, system-ui`;
          ctx.fillStyle = "var(--muted-foreground, #666)";
          ctx.textAlign = "center";
          ctx.fillText(n.type === "domain" ? n.label : n.label, n.x, n.y - n.r - 6);
        }
      }
    };

    const loop = () => {
      if (alpha > 0.01 && tick < 400) {
        step();
        tick += 1;
      }
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [rawNodes, rawEdges]);

  function hitTest(ev: React.MouseEvent<HTMLCanvasElement>): SimNode | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    for (let i = simNodesRef.current.length - 1; i >= 0; i--) {
      const n = simNodesRef.current[i];
      const dx = n.x - x;
      const dy = n.y - y;
      if (dx * dx + dy * dy <= (n.r + 4) ** 2) return n;
    }
    return null;
  }

  const domainAssetCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of rawNodes) {
      if (n.type === "asset") {
        const d = n.domain ?? "general";
        m.set(d, (m.get(d) ?? 0) + 1);
      }
    }
    return m;
  }, [rawNodes]);

  if (isLoading) {
    return <div className="text-muted-foreground text-sm py-16 text-center">加载知识图谱中…</div>;
  }
  if (!data || rawNodes.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-16 text-center">
        暂无可视化图谱数据——入库资产后这里会展示资产 ↔ 业务域 ↔ 共被引关系图。
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-4 flex-wrap text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-full border-2" style={{ borderColor: VIZ_FALLBACK[0] }} />业务域枢纽</span>
        <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-full" style={{ backgroundColor: VIZ_FALLBACK[1] }} />知识资产（半径 ∝ 分块数）</span>
        <span className="flex items-center gap-1.5"><span className="inline-block w-4 border-t border-dashed" style={{ borderColor: VIZ_FALLBACK[0] }} />共被引（同查询命中）</span>
        <span>节点 {rawNodes.length} / 边 {rawEdges.length}{rawNodes.length >= MAX_NODES ? `（已按权重截断前 ${MAX_NODES}）` : ""}</span>
      </div>

      <div ref={containerRef} className="border rounded-lg overflow-hidden bg-card">
        <canvas
          ref={canvasRef}
          className="block cursor-pointer"
          style={{ width: "100%", height: 480 }}
          onMouseMove={(e) => {
            const hit = hitTest(e);
            hoveredRef.current = hit;
            setHovered(hit);
          }}
          onMouseLeave={() => {
            hoveredRef.current = null;
            setHovered(null);
          }}
          onClick={(e) => setSelected(hitTest(e))}
        />
      </div>

      {selected && (
        <div className="border rounded-lg p-4 text-sm space-y-1">
          <div className="font-medium">{selected.type === "domain" ? `业务域：${selected.label}` : selected.label}</div>
          {selected.type === "domain" ? (
            <div className="text-xs text-muted-foreground">资产 {domainAssetCount.get(selected.label) ?? 0} 个</div>
          ) : (
            <div className="text-xs text-muted-foreground flex gap-3 flex-wrap">
              <span>状态：{STATUS_LABEL[selected.status ?? ""] ?? selected.status}</span>
              <span>业务域：{selected.domain}</span>
              <span>分块数：{selected.weight}</span>
              <span className="font-mono">ID {selected.id.slice(0, 8)}</span>
            </div>
          )}
        </div>
      )}

      {hovered && !selected && (
        <div className="text-xs text-muted-foreground">
          {hovered.type === "domain" ? `业务域：${hovered.label}` : `${hovered.label}（${STATUS_LABEL[hovered.status ?? ""] ?? hovered.status}）`} —— 点击查看详情
        </div>
      )}
    </div>
  );
}
