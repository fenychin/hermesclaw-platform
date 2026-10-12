/**
 * ResearchReportCardV2 —— PR-2 语义化研究报告 UI 卡片入口
 *
 * 11 段渲染顺序(任务清单硬性规定):
 *   1. Header
 *   2. Direct Answer
 *   3. Trust / Governance Strip
 *   4. Key Findings
 *   5. Comparison Tables
 *   6. Evidence-backed Charts
 *   7. Collapsible Sections
 *   8. Recommendations
 *   9. Limitations(夹在 Recommendations 与 Sources Drawer 之间,显式)
 *  10. Sources Drawer(Sheet)
 *  11. Governance Drawer(Sheet)
 *
 * 设计原则:
 *  - 仅消费结构化、已校验报告(report 已是 zod.parse 后的对象)
 *  - 不发起任何 fetch POST / apiClient.*Post* / connector call
 *  - 流式未完成时该组件不挂载(pr-1 的 isStreaming 闸门保护)
 *  - 缺失字段全部显示"未提供",**绝不**伪造
 *
 * 不引入第二套 Markdown parser;复用 MarkdownRenderer(含 MarkdownErrorBoundary)。
 * 不引入新依赖;图表用现有 `recharts`(^3.8.1 已存在)。
 *
 * data-testid:
 *  - research-report-card-v2 根
 */

"use client";

import { useState, useCallback } from "react";

import type {
  ResearchReportBodyV2,
  ResearchReportV2Metadata,
} from "@orrix/agent-os/event-contracts";
import type { ExistingExecutionTrace } from "@/types/research-report-v2-ui";

import { Header } from "./header";
import { DirectAnswer } from "./direct-answer";
import { GovernanceStrip } from "./governance-strip";
import { KeyFindings } from "./key-findings";
import { CompareTables } from "./compare-table";
import { ChartsSection } from "./charts-section";
import { CollapsibleSections } from "./sections";
import { Recommendations } from "./recommendations";
import { PptGenerationCard } from "./ppt-generation-card";
import { SourcesDrawer } from "./sources-drawer";
import { GovernanceDrawer } from "./governance-drawer";
import type { PptGenerationRequest } from "@/lib/ppt-generation";

export interface ResearchReportCardV2Props {
  /**
   * 已通过 ResearchReportBodyV2Schema 校验的对象。
   * 组件内不再做 JSON 解析或任何 schema 二次校验(任务硬性规定)。
   */
  report: ResearchReportBodyV2;
  /** 现有 execution trace 概要;不存在 → 字段显示"未提供" */
  trace?: ExistingExecutionTrace;
  /**
   * PR-1 V2 metadata(reportRevision / promptVersion / quality.issues / presentationStatus / previousRevisionId)。
   * 与 report.quality 不同:metadata 来自 POST 透传的 governance 字段,质量"详情"权威;
   * body.quality 是 LLM 直出。优先 metadata,缺则 body.quality。
   */
  metadata?: ResearchReportV2Metadata;
  /**
   * 展示态 — 'ready' 正常;'degraded' 时 Header 出现额外 amber 提示
   * (不影响内容渲染,但能告诉用户"渲染降级但仍可读")
   */
  presentationStatus?: "ready" | "degraded";
  /**
   * 确认生成演示 PPT 的回调。传值后组件会在报告底部渲染「生成演示 PPT」指引卡片
   * (风格 + 页数内联选择)；未传则不渲染该卡片(兼容旧调用方/测试)。
   */
  onGeneratePpt?: (req: PptGenerationRequest) => void;
}

export function ResearchReportCardV2({
  report,
  trace,
  metadata,
  presentationStatus,
  onGeneratePpt,
}: ResearchReportCardV2Props) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [governanceOpen, setGovernanceOpen] = useState(false);

  const openSources = useCallback(() => setSourcesOpen(true), []);
  const openGovernance = useCallback(() => setGovernanceOpen(true), []);
  const closeSources = useCallback(() => setSourcesOpen(false), []);
  const closeGovernance = useCallback(() => setGovernanceOpen(false), []);

  return (
    <article
      className="my-3 overflow-hidden rounded-lg border border-border bg-card"
      data-testid="research-report-card-v2"
      aria-label={`研究報告:${report.title}`}
    >
      <Header
        report={report}
        trace={trace}
        metadata={metadata}
        presentationStatus={presentationStatus}
        onOpenSources={openSources}
        onOpenGovernance={openGovernance}
      />
      <DirectAnswer report={report} onOpenSources={openSources} />
      <GovernanceStrip report={report} trace={trace} />
      <KeyFindings report={report} onOpenSources={openSources} />
      <CompareTables report={report} onOpenSources={openSources} />
      <ChartsSection report={report} onOpenSources={openSources} />
      <CollapsibleSections report={report} onOpenSources={openSources} />
      <Recommendations report={report} />

      {/* 「生成演示 PPT」指引卡片 — 仅当上层传入 onGeneratePpt 时渲染 */}
      {onGeneratePpt ? (
        <PptGenerationCard report={report} onGeneratePpt={onGeneratePpt} />
      ) : null}

      <SourcesDrawer
        open={sourcesOpen}
        onOpenChange={closeSources}
        report={report}
      />
      <GovernanceDrawer
        open={governanceOpen}
        onOpenChange={closeGovernance}
        report={report}
        trace={trace}
        metadata={metadata}
      />
    </article>
  );
}

export default ResearchReportCardV2;
