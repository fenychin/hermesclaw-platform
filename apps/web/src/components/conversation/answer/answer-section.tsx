/**
 * AnswerSection — 回答章节
 *
 * 支持 collapsible 折叠，使用语义化 button + aria-expanded。
 * bodyMarkdown 通过 MarkdownRenderer 渲染。
 * collapsible=false 时不显示折叠按钮。
 * 折叠时不渲染 Markdown body（惰性渲染）。
 */
"use client"

import { useState, useCallback, memo } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { MarkdownRenderer } from "@/components/common/markdown-renderer"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface AnswerSectionProps {
  section: AnswerViewModel["sections"][number]
  className?: string
}

export const AnswerSection = memo(function AnswerSection({
  section,
  className,
}: AnswerSectionProps) {
  const [expanded, setExpanded] = useState(
    section.collapsible ? section.defaultExpanded : true,
  )

  const handleToggle = useCallback(() => {
    setExpanded((prev) => !prev)
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        handleToggle()
      }
    },
    [handleToggle],
  )

  const contentId = `section-content-${section.sectionId}`
  const buttonId = `section-button-${section.sectionId}`

  // 非折叠章节：直接渲染
  if (!section.collapsible) {
    return (
      <section className={cn("space-y-2", className)}>
        <h4 className="text-sm font-semibold text-foreground">
          {section.heading}
        </h4>
        <div className="prose prose-sm prose-invert max-w-none">
          <MarkdownRenderer content={section.bodyMarkdown} />
        </div>
      </section>
    )
  }

  // 折叠章节
  return (
    <section className={cn("space-y-1", className)}>
      <button
        type="button"
        id={buttonId}
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
        aria-expanded={expanded}
        aria-controls={contentId}
        className={cn(
          "flex w-full items-center gap-2 text-left text-sm font-semibold text-foreground transition-colors hover:text-foreground/80",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-md",
        )}
      >
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 transition-transform",
            expanded ? "rotate-0" : "-rotate-90",
          )}
          aria-hidden="true"
        />
        {section.heading}
      </button>
      {expanded && (
        <div
          id={contentId}
          role="region"
          aria-labelledby={buttonId}
          className="prose prose-sm prose-invert max-w-none pl-6"
        >
          <MarkdownRenderer content={section.bodyMarkdown} />
        </div>
      )}
    </section>
  )
})
