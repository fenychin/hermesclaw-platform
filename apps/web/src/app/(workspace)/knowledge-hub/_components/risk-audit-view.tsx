"use client";

/**
 * Risk & Audit 视图（KB-2）
 * 展示查询回执的自动化等级、风险等级、审批状态、事件流状态、回执完整性与审计 Trace。
 */
import type { KnowledgeReceiptView } from "@/lib/knowledge-types";

export function RiskAuditView({ receipts, loading }: { receipts: KnowledgeReceiptView[]; loading: boolean }) {
  if (loading) {
    return <div className="text-muted-foreground text-sm py-8 text-center">加载审计记录中…</div>;
  }
  if (receipts.length === 0) {
    return (
      <div className="text-muted-foreground text-sm py-8 text-center">
        暂无审计回执。知识查询后这里会展示治理与审计状态。
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted-foreground text-xs border-b">
            <th className="py-2 pr-3 font-medium">回执</th>
            <th className="py-2 pr-3 font-medium">自动化等级</th>
            <th className="py-2 pr-3 font-medium">风险</th>
            <th className="py-2 pr-3 font-medium">审批状态</th>
            <th className="py-2 pr-3 font-medium">事件流</th>
            <th className="py-2 pr-3 font-medium">回执完整性</th>
            <th className="py-2 pr-3 font-medium">审计 Trace</th>
          </tr>
        </thead>
        <tbody>
          {receipts.map((r) => (
            <tr key={r.receiptId} className="border-b last:border-0">
              <td className="py-2 pr-3 font-mono text-xs">{r.receiptId.slice(0, 8)}</td>
              <td className="py-2 pr-3">{r.automationLevel}</td>
              <td className="py-2 pr-3">{r.riskLevel}</td>
              <td className="py-2 pr-3">{r.approvalStatus}</td>
              <td className="py-2 pr-3">{r.eventStreamStatus}</td>
              <td className="py-2 pr-3">{r.receiptCompleteness}</td>
              <td className="py-2 pr-3">
                <a
                  href={`/api/audit?traceId=${encodeURIComponent(r.auditTraceId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary font-mono text-xs hover:underline"
                  title={r.auditTraceId}
                >
                  {r.auditTraceId.slice(0, 12)}
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
