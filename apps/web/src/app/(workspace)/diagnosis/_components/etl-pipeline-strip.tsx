"use client";

import { ChevronRight, Database, FileSearch, HardDrive, ScanText, SplitSquareHorizontal } from "lucide-react";
import { estimateKnowledgeEtl } from "@/lib/compass/knowledge-etl";
import type { CompassCountry, KnowledgePipeline } from "@orrix/agent-os/event-contracts";
import { cn } from "@/lib/utils";

interface EtlPipelineStripProps {
  pipeline: KnowledgePipeline;
  country: CompassCountry;
}

/**
 * 5 步知识库 ETL 管线图（驾驶舱常驻）：每个节点实时显示左侧勾选的配置参数，
 * 节点间以流光箭头连接。
 */
export function EtlPipelineStrip({ pipeline, country }: EtlPipelineStripProps) {
  const etl = estimateKnowledgeEtl(pipeline, country);

  const nodes: { icon: React.ReactNode; title: string; echo: string }[] = [
    {
      icon: <FileSearch className="size-3.5" />,
      title: "多模态文档源",
      echo: `${pipeline.assetTypes.length} 类 · ${pipeline.totalDocPages.toLocaleString("en-US")} 页 + ${pipeline.totalAvHours.toLocaleString("en-US")}h`,
    },
    {
      icon: <ScanText className="size-3.5" />,
      title: "OCR/表格公式清洗",
      echo: `${pipeline.cleaningOperators.length} 算子${pipeline.cleaningOperators.includes("privacy_masking") ? " · 合规脱敏" : ""}`,
    },
    {
      icon: <SplitSquareHorizontal className="size-3.5" />,
      title: "语义分片",
      echo: `${pipeline.chunkSizeTokens} Token · 重叠 ${pipeline.chunkOverlapPct}%`,
    },
    {
      icon: <Database className="size-3.5" />,
      title: "Embedding + 知识图谱",
      echo: `混合检索${pipeline.hybridRetrieval ? "✓" : "✗"} · 图谱${pipeline.graphExtraction ? "✓" : "✗"}`,
    },
    {
      icon: <HardDrive className="size-3.5" />,
      title: pipeline.vectorStore === "pgvector" ? "PGVector 落库" : pipeline.vectorStore === "qdrant_milvus" ? "Qdrant/Milvus 落库" : "重排护栏落库",
      echo: `${etl.estimatedChunks.toLocaleString("en-US")} chunks · ${etl.vectorMemoryGB} GB`,
    },
  ];

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">知识库 ETL 管线（5 步）</span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          准确率基线 {etl.accuracyBeforePct}% → <b className="text-brand">{etl.accuracyAfterPct}%+</b>
        </span>
      </div>
      <div className="flex items-stretch gap-1 overflow-x-auto pb-1">
        {nodes.map((node, i) => (
          <div key={node.title} className="flex min-w-0 items-stretch gap-1">
            <div
              className={cn(
                "flex min-w-24 flex-1 flex-col gap-1 rounded-md border bg-card px-2.5 py-2",
                i === nodes.length - 1 ? "border-brand/40" : "border-border",
              )}
            >
              <span className="flex items-center gap-1.5 text-brand">{node.icon}</span>
              <span className="whitespace-nowrap text-[11px] font-medium leading-tight text-foreground">
                {node.title}
              </span>
              <span className="whitespace-nowrap text-[10px] leading-tight text-muted-foreground">
                {node.echo}
              </span>
            </div>
            {i < nodes.length - 1 && (
              <span className="etl-flow-arrow flex shrink-0 items-center" aria-hidden>
                <ChevronRight className="size-3.5 text-brand/70" />
              </span>
            )}
          </div>
        ))}
      </div>
      <style>{`
        @keyframes etl-flow {
          0%, 100% { opacity: 0.35; transform: translateX(0); }
          50% { opacity: 1; transform: translateX(2px); }
        }
        .etl-flow-arrow { animation: etl-flow 1.6s ease-in-out infinite; }
      `}</style>
    </div>
  );
}
