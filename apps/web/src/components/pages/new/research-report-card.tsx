"use client";

/**
 * Research Report Card —— 深度研究报告 artifact 卡片（SEARCH-P2-#102）
 *
 * 通过 conversation-area.tsx 的 <!-- REPORT_JSON: {...} --> 拦截渲染。
 * 结构：标题 + 一句话结论 → 独到见解（永远展开） → 章节（折叠） → 来源 → 操作栏
 */

import { useState } from "react"
import { Star, ChevronDown, ChevronRight, Copy, ExternalLink } from "lucide-react"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { apiClient } from "@/lib/api-client"
import { MarkdownRenderer } from "@/components/common/markdown-renderer"
import { SafeExternalLink } from "@/components/common/external-link-guard"
import { Button } from "@/components/ui/button"
import type { SearchReportBody } from "@orrix/agent-os/event-contracts"

export function ResearchReportCard({ body }: { body: SearchReportBody }) {
  const [expandedSections, setExpandedSections] = useState<Set<number>>(new Set())
  const [saving, setSaving] = useState(false)

  const toggleSection = (idx: number) => {
    setExpandedSections((prev) => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(body, null, 2))
      toast.success("已复制研究报告 JSON")
    } catch {
      toast.error("复制失败")
    }
  }

  const handleSaveToLibrary = async () => {
    setSaving(true)
    try {
      const res = await apiClient.saveReport({
        bodyJson: JSON.stringify(body),
        title: body.title,
      })
      toast.success("已收藏到资料库", {
        description: `「${res.title}」已保存`,
        action: {
          label: "查看",
          onClick: () => window.open("/workspace/research", "_blank"),
        },
      })
    } catch (err) {
      toast.error("收藏失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="my-3 rounded-xl border border-border bg-card overflow-hidden" data-testid="research-report-card">
      {/* 头部：标题 + 操作 */}
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border bg-accent/30">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-foreground leading-snug">{body.title}</h3>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleCopyJson}
            className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors px-2 py-1 rounded-md hover:bg-accent"
            title="复制研究报告 JSON"
          >
            <Copy className="size-3" />
            复制
          </button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleSaveToLibrary}
            disabled={saving}
            className="text-[11px] text-primary hover:bg-primary/10 gap-1"
            data-testid="research-report-save-btn"
          >
            <Star className={cn("size-3", saving && "animate-pulse")} />
            {saving ? "收藏中…" : "收藏"}
          </Button>
        </div>
      </div>

      {/* 一句话结论 */}
      <div className="px-4 py-2.5 border-b border-border/50">
        <p className="text-xs text-muted-foreground leading-relaxed">
          <span className="font-semibold text-foreground">结论：</span>
          {body.summary}
        </p>
      </div>

      {/* 独到见解（永远展开） */}
      <div className="px-4 py-2.5 border-b border-border/50">
        <div className="flex items-center gap-1.5 mb-2">
          <Star className="size-3.5 text-amber-500 fill-amber-500" />
          <span className="text-xs font-semibold text-foreground">
            独到见解（{body.insights.length}）
          </span>
        </div>
        <ul className="space-y-1.5">
          {body.insights.map((insight, i) => (
            <li key={i} className="text-xs text-foreground/85 leading-relaxed pl-3 border-l-2 border-amber-500/30">
              {insight}
            </li>
          ))}
        </ul>
      </div>

      {/* 章节（默认折叠） */}
      <div className="px-4 py-2.5 border-b border-border/50">
        <div className="flex items-center gap-1.5 mb-2">
          <ChevronDown className="size-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold text-foreground">
            章节（{body.sections.length}）
          </span>
        </div>
        <div className="space-y-1">
          {body.sections.map((section, idx) => {
            const open = expandedSections.has(idx)
            return (
              <div key={idx} className="rounded-md border border-border/50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleSection(idx)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-foreground hover:bg-accent transition-colors"
                >
                  {open ? (
                    <ChevronDown className="size-3 shrink-0" />
                  ) : (
                    <ChevronRight className="size-3 shrink-0" />
                  )}
                  {section.heading}
                </button>
                {open && (
                  <div className="px-3 pb-3 pt-1 border-t border-border/30">
                    <MarkdownRenderer content={section.body} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* 来源 */}
      <div className="px-4 py-2.5">
        <div className="flex items-center gap-1.5 mb-2">
          <ExternalLink className="size-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold text-foreground">
            来源（{body.sources.length}）
          </span>
        </div>
        <ul className="space-y-1">
          {body.sources.map((s, i) => (
            <li key={i} className="text-[11px]">
              <SafeExternalLink
                url={s.url}
                className="text-primary hover:underline truncate block"
              >
                {s.title}
              </SafeExternalLink>
              {s.snippet && (
                <p className="text-muted-foreground text-[10px] mt-0.5 truncate">
                  {s.snippet}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}