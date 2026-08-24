/**
 * AnswerEvidenceItem — 单条证据项
 *
 * 显示 verification badge / kind label / label / excerpt / createdAt / URI / IDs。
 * URI 只允许 https/http/相对链接，拒绝 javascript:/data:/file:。
 * sourceHash 默认折叠。
 */
import { useState } from "react"
import { ExternalLink, ShieldAlert } from "lucide-react"
import { cn } from "@/lib/utils"
import { SafeExternalLink } from "@/components/common/external-link-guard"
import type { EvidenceRef } from "@orrix/agent-os/event-contracts"
import {
  getEvidenceKindLabel,
  getVerificationDisplay,
  isSafeUri,
  isHttpUri,
  truncateId,
} from "./answer-card-utils"

const VERIFICATION_TONE: Record<string, string> = {
  success: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  warning: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  info: "bg-blue-500/15 text-blue-400 border-blue-500/30",
  neutral: "bg-muted text-muted-foreground border-border",
}

export interface AnswerEvidenceItemProps {
  evidence: EvidenceRef
  className?: string
}

export function AnswerEvidenceItem({
  evidence,
  className,
}: AnswerEvidenceItemProps) {
  const [showSourceHash, setShowSourceHash] = useState(false)
  const verification = getVerificationDisplay(evidence.verification)
  const kindLabel = getEvidenceKindLabel(evidence.kind)
  const safeUri = isSafeUri(evidence.uri)
  const isHttp = isHttpUri(evidence.uri)

  return (
    <div
      className={cn(
        "rounded-md border border-border bg-card p-3 space-y-2",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs font-medium",
            VERIFICATION_TONE[verification.tone],
          )}
        >
          {verification.label}
        </span>
        <span className="text-xs text-muted-foreground">{kindLabel}</span>
      </div>

      <p className="text-sm text-foreground">{evidence.label}</p>

      {evidence.excerpt && (
        <p className="text-xs text-muted-foreground line-clamp-3">
          {evidence.excerpt}
        </p>
      )}

      {safeUri && (
        <SafeExternalLink
          url={evidence.uri!}
          className="inline-flex items-center gap-1 text-xs text-blue-400 hover:underline"
        >
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
          {evidence.uri!.length > 60
            ? truncateId(evidence.uri!, 30, 10)
            : evidence.uri}
          {isHttp && (
            <span className="inline-flex items-center gap-0.5 text-amber-400">
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">非加密连接</span>
            </span>
          )}
        </SafeExternalLink>
      )}

      {/* 真实关联 IDs */}
      {(evidence.taskId || evidence.workflowRunId || evidence.eventId || evidence.receiptId) && (
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {evidence.taskId && (
            <span>Task: <code className="font-mono">{truncateId(evidence.taskId)}</code></span>
          )}
          {evidence.workflowRunId && (
            <span>Workflow: <code className="font-mono">{truncateId(evidence.workflowRunId)}</code></span>
          )}
          {evidence.eventId && (
            <span>Event: <code className="font-mono">{truncateId(evidence.eventId)}</code></span>
          )}
          {evidence.receiptId && (
            <span>Receipt: <code className="font-mono">{truncateId(evidence.receiptId)}</code></span>
          )}
        </div>
      )}

      {/* sourceHash 默认折叠 */}
      {evidence.sourceHash && (
        <div>
          <button
            type="button"
            onClick={() => setShowSourceHash((v) => !v)}
            className="text-xs text-muted-foreground hover:text-foreground"
            aria-expanded={showSourceHash}
          >
            {showSourceHash ? "隐藏" : "显示"} sourceHash
          </button>
          {showSourceHash && (
            <code className="block mt-1 text-xs font-mono text-muted-foreground break-all">
              {evidence.sourceHash}
            </code>
          )}
        </div>
      )}

      <p className="text-xs text-muted-foreground/70">
        {new Date(evidence.createdAt).toLocaleString("zh-CN")}
      </p>
    </div>
  )
}
