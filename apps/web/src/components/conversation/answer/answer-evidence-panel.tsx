/**
 * AnswerEvidencePanel — 证据聚合面板
 *
 * 卡片内只显示聚合摘要 + "查看证据"按钮。
 * evidence 为空时显示"本回答未使用外部执行证据"。
 */
import { FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import {
  getEvidenceStats,
  getReceiptCompletenessLabel,
  getEventStreamStatusLabel,
} from "./answer-card-utils"
import { AnswerEmptyEvidenceState } from "./answer-empty-evidence-state"

export interface AnswerEvidencePanelProps {
  evidence: AnswerViewModel["evidence"]
  receiptCompleteness: AnswerViewModel["governance"]["receiptCompleteness"]
  eventStreamStatus: AnswerViewModel["governance"]["eventStreamStatus"]
  onOpenEvidence?: () => void
  className?: string
}

export function AnswerEvidencePanel({
  evidence,
  receiptCompleteness,
  eventStreamStatus,
  onOpenEvidence,
  className,
}: AnswerEvidencePanelProps) {
  if (!evidence || evidence.length === 0) {
    return <AnswerEmptyEvidenceState className={className} />
  }

  const stats = getEvidenceStats(evidence)

  return (
    <div
      className={cn(
        "rounded-md border border-border bg-muted/20 p-3 space-y-2",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <FileText className="h-4 w-4" aria-hidden="true" />
        证据
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        {stats.verified > 0 && <p>已验证证据：{stats.verified}</p>}
        {stats.partial > 0 && <p>部分验证：{stats.partial}</p>}
        {stats.unverified > 0 && <p>待确认/推断：{stats.unverified + stats.inference}</p>}
        <p>回执完整度：{getReceiptCompletenessLabel(receiptCompleteness)}</p>
        <p>事件流：{getEventStreamStatusLabel(eventStreamStatus)}</p>
      </div>

      {onOpenEvidence && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onOpenEvidence}
        >
          查看证据
        </Button>
      )}
    </div>
  )
}
