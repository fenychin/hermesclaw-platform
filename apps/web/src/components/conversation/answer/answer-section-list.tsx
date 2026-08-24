/**
 * AnswerSectionList — 回答章节列表
 *
 * 按 sections 原始顺序渲染。稳定 React key：section.sectionId。
 */
import { cn } from "@/lib/utils"
import { AnswerSection } from "./answer-section"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"

export interface AnswerSectionListProps {
  sections: AnswerViewModel["sections"]
  className?: string
}

export function AnswerSectionList({
  sections,
  className,
}: AnswerSectionListProps) {
  if (!sections || sections.length === 0) {
    return null
  }

  return (
    <div className={cn("space-y-4", className)}>
      {sections.map((section) => (
        <AnswerSection
          key={section.sectionId}
          section={section}
        />
      ))}
    </div>
  )
}
