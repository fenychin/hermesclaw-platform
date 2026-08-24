/**
 * ResearchReportCardV2 / CompareTable
 *
 * 段 5 —— Comparison Tables(受控数据表,**绝不**转回 Markdown)
 *
 * 任务清单硬性规定:
 *  - 外层 `max-w-full` + `overflow-x-auto`(页面**不**横滚,表格局部滚)
 *  - `<table className="table-fixed">`(列宽由内容决定,但留出 min-w 可控)
 *  - 表后固定显示 `interpretation`
 *  - 防御性:即便 schema 已校验 row.cell.length === columns.length,UI 也再次校验
 *  - 缺失 evidence refs 时仍渲染表格(列空)
 *  - 不得吞掉正文段落
 *
 * data-testid:
 *  - research-report-card-v2-compare-tables
 *  - research-report-card-v2-compare-table-{idx}
 *  - 内部 -columns-thead / -row-{ridx}-cell-{cidx}
 */

"use client";

import { Eye, ClipboardList } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

export interface CompareTableProps {
  report: ResearchReportBodyV2;
  onOpenSources?: () => void;
}

/**
 * 单表渲染。每个表独立 <section> 包外层 overflow-x-auto。
 * 表格列宽固定(table-fixed)避免内容变化导致列宽跳动。
 */
function CompareTable({
  table,
  idx,
  onOpenSources,
}: {
  table: ResearchReportBodyV2["comparisons"][number];
  idx: number;
  onOpenSources?: () => void;
}) {
  // 防御性：过滤 rows 中与 columns 数量不等的行（schema 已校验，UI 仍然兜底）
  const alignedRows = table.rows.filter(
    (r) => Array.isArray(r) && r.length === table.columns.length,
  );
  const droppedRowCount = table.rows.length - alignedRows.length;

  return (
    <article
      className="rounded-md border border-border/60 bg-card"
      data-testid={`research-report-card-v2-compare-table-${idx}`}
    >
      <header className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2">
        <span
          className="inline-flex items-center gap-1 text-[12px] font-medium"
          aria-label={`比较表 ${table.title}`}
        >
          <ClipboardList className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {table.title}
        </span>
        <span className="text-[11px] text-muted-foreground">
          {table.columns.length} 列 · {alignedRows.length} 行
          {droppedRowCount > 0 ? ` · 已丢弃 ${droppedRowCount} 行不合法` : ""}
        </span>
      </header>
      <div className="max-w-full overflow-x-auto" data-testid={`research-report-card-v2-compare-table-${idx}-scroll`}>
        <table
          className="w-full table-fixed border-collapse text-xs"
          data-testid={`research-report-card-v2-compare-table-${idx}-body`}
        >
          <thead className="bg-muted/30">
            <tr>
              {table.columns.map((col, cidx) => (
                <th
                  key={cidx}
                  scope="col"
                  className="border-b border-border/60 px-3 py-2 text-left align-top font-mono text-[10px] uppercase tracking-wider text-muted-foreground"
                  data-testid={`research-report-card-v2-compare-table-${idx}-col-${cidx}`}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {alignedRows.map((row, ridx) => (
              <tr
                key={ridx}
                className={cn(
                  ridx % 2 === 1 && "bg-muted/10",
                )}
                data-testid={`research-report-card-v2-compare-table-${idx}-row-${ridx}`}
              >
                {row.map((cell, cidx) => (
                  <td
                    key={cidx}
                    className="break-words border-b border-border/20 px-3 py-2 align-top text-foreground"
                    data-testid={`research-report-card-v2-compare-table-${idx}-row-${ridx}-cell-${cidx}`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="flex flex-wrap items-start justify-between gap-2 border-t border-border/40 px-3 py-2 text-[12px]">
        <p
          className="text-muted-foreground"
          data-testid={`research-report-card-v2-compare-table-${idx}-interpretation`}
        >
          <span className="font-mono uppercase text-[10px] tracking-wider">interpretation</span>{" "}
          {table.interpretation}
        </p>
        {onOpenSources && table.evidenceRefs.length > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={onOpenSources}
            data-testid={`research-report-card-v2-compare-table-${idx}-view-evidence`}
            aria-label={`查看 ${table.title} 的证据`}
          >
            <Eye className="mr-1 size-3" aria-hidden="true" />
            查看 {table.evidenceRefs.length} 证据
          </Button>
        ) : null}
      </footer>
    </article>
  );
}

export function CompareTables({ report, onOpenSources }: CompareTableProps) {
  const tables = report.comparisons;

  if (tables.length === 0) return null;

  return (
    <section
      className="border-b border-border/40 bg-card/50 px-4 py-3"
      data-testid="research-report-card-v2-compare-tables"
      aria-label="比较表"
    >
      <header className="mb-2 flex items-center gap-2">
        <ClipboardList className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="text-[11px] font-mono uppercase tracking-widest text-muted-foreground">
          comparisons
        </span>
        <span className="text-[11px] text-muted-foreground">
          共 <span className="font-mono">{tables.length}</span> 张
        </span>
      </header>
      <div className="flex flex-col gap-3">
        {tables.map((table, idx) => (
          <CompareTable
            key={table.id}
            table={table}
            idx={idx}
            onOpenSources={onOpenSources}
          />
        ))}
      </div>
    </section>
  );
}
