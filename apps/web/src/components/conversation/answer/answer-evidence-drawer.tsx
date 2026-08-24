/**
 * AnswerEvidenceDrawer — 证据详情抽屉
 *
 * 右侧 Sheet/Drawer，展示每条证据的详细信息。
 * Header 显示"证据与执行依据 — 仅展示 Hermes 已附加到本回答的证据引用"。
 * 不新增 receipt 拉取接口。
 */
"use client"

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet"
import { ScrollArea } from "@/components/ui/scroll-area"
import type { AnswerViewModel } from "@orrix/agent-os/event-contracts"
import { AnswerEvidenceItem } from "./answer-evidence-item"

export interface AnswerEvidenceDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  evidence: AnswerViewModel["evidence"]
  governance: AnswerViewModel["governance"]
}

export function AnswerEvidenceDrawer({
  open,
  onOpenChange,
  evidence,
}: AnswerEvidenceDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-md flex flex-col"
      >
        <SheetHeader>
          <SheetTitle>证据与执行依据</SheetTitle>
          <SheetDescription>
            仅展示 ORRIX Core 已附加到本回答的证据引用。
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1 px-4 pb-4">
          <div className="space-y-3">
            {evidence.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4">
                本回答未使用外部执行证据。
              </p>
            ) : (
              evidence.map((ev) => (
                <AnswerEvidenceItem key={ev.evidenceId} evidence={ev} />
              ))
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
