/**
 * M8 共用组件: 审计追溯面板
 *
 * 任务 5 要求：每个关键状态展示旁提供 auditTraceId 跳转/复制入口。
 * 此组件点击展开后展示完整的 AuditLog 链路（动作、操作者、详情、时间）。
 *
 * @module apps/web
 */

"use client"

import { useState, useEffect } from "react"
import { History, Copy, Check, ChevronDown, ChevronUp, ExternalLink } from "lucide-react"
import type { AuditTraceItem } from "@/hooks/use-runtime-approvals"

interface AuditTracePanelProps {
  /** 触发追溯的目标 ID（runtimeId / checkpointId / capabilityKey 等） */
  targetId: string
  workspaceId: string
  /** 面板默认是否展开 */
  defaultExpanded?: boolean
}

export function AuditTracePanel({
  targetId,
  workspaceId,
  defaultExpanded = false,
}: AuditTracePanelProps) {
  const [traces, setTraces] = useState<AuditTraceItem[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    if (!isExpanded) return // 折叠时不拉取（节省请求）

    let active = true
    setIsLoading(true)
    setError(null)
    fetch(
      `/api/audit/trace?targetId=${encodeURIComponent(targetId)}&workspaceId=${encodeURIComponent(workspaceId)}`,
    )
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((body) => {
        if (!active) return
        setTraces(body.data?.traces ?? [])
      })
      .catch((err) => {
        if (!active) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [targetId, workspaceId, isExpanded])

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopiedId(key)
    setTimeout(() => setCopiedId(null), 2000)
  }

  return (
    <div className="border-t border-border/40 pt-2 mt-2">
      <button
        type="button"
        onClick={() => setIsExpanded((v) => !v)}
        className="text-[10px] text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
      >
        {isExpanded ? (
          <>
            <ChevronUp className="size-3" /> 收起审计链
          </>
        ) : (
          <>
            <ChevronDown className="size-3" />
            <History className="size-3" /> 查看审计链 ({traces.length || "?"} 条)
          </>
        )}
      </button>

      {isExpanded && (
        <div className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
          {isLoading && (
            <div className="text-[10px] text-muted-foreground italic">加载中...</div>
          )}
          {error && (
            <div className="text-[10px] text-danger italic">加载失败：{error}</div>
          )}
          {!isLoading && !error && traces.length === 0 && (
            <div className="text-[10px] text-muted-foreground italic">暂无审计记录</div>
          )}
          {traces.map((t) => (
            <div
              key={t.id}
              className="bg-card/30 border border-border/40 rounded px-2 py-1.5 text-[10px] space-y-0.5"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-primary">{t.action}</span>
                <span className="text-muted-foreground">
                  {new Date(t.createdAt).toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground">操作者:</span>
                <span className="font-mono text-foreground">{t.actor}</span>
              </div>
              {t.detail && (
                <div className="text-muted-foreground line-clamp-2" title={t.detail}>
                  {t.detail}
                </div>
              )}
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground font-mono text-[9px]">
                  audit.id: {t.id.slice(0, 16)}...
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(t.id, t.id)}
                  className="text-muted-foreground hover:text-foreground"
                  title="复制 audit id"
                >
                  {copiedId === t.id ? (
                    <Check className="size-2.5 text-success" />
                  ) : (
                    <Copy className="size-2.5" />
                  )}
                </button>
                <a
                  href={`/audit?targetId=${t.id}`}
                  className="text-muted-foreground hover:text-foreground"
                  title="在新页面打开完整 audit 详情"
                >
                  <ExternalLink className="size-2.5" />
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}