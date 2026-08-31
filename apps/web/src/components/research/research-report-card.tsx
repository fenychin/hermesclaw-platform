"use client"

/**
 * ResearchReportCard — 深研报告「折叠卡片」（2026-08-30 持久化修复）
 *
 * 挂在对话报告消息内（StreamdownRenderer 识别 research-report-card 代码块时渲染）。
 * 定位：让报告"可找回"——即使关闭/刷新页面后重新打开对话，仍能点击卡片
 * 恢复右栏完整报告（HTML / Markdown）。
 *
 * 交互：
 * - 主体（标题行）点击 → 直接恢复右栏报告（主操作）
 * - 右上角 chevron → 展开/收起详情（来源数量等）
 *
 * 数据：payload 由消息内 base64 JSON 解码得到，不含交互外置依赖。
 */

import { useState } from "react"
import { motion, AnimatePresence } from "framer-motion"
import { Telescope, ChevronDown, ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import type { ResearchReportCardPayload } from "@/lib/research-report-card-block"

export function ResearchReportCard({ payload }: { payload: ResearchReportCardPayload }) {
  const [open, setOpen] = useState(false)
  const restoreFromReport = useResearchStudioStore((s) => s.restoreFromReport)

  const handleOpenReport = () => {
    restoreFromReport({
      topic: payload.topic,
      language: payload.language,
      industryId: payload.industryId,
      model: payload.model,
      synthesis: payload.synthesis,
      sourceUrls: payload.sourceUrls,
    })
  }

  return (
    <div
      className="my-3 rounded-lg border border-border bg-card shadow-sm overflow-hidden"
      data-testid="research-report-card"
    >
      {/* 可点击主体：点击即打开报告 */}
      <button
        type="button"
        onClick={handleOpenReport}
        className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-muted/40 transition-colors"
        title="点击打开深度研究报告"
      >
        <div className="flex items-center justify-center size-8 rounded-md bg-primary/10 text-primary shrink-0">
          <Telescope className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground truncate">
            {payload.topic || "深度研究报告"}
          </div>
          <div className="text-xs text-muted-foreground truncate">
            点击打开完整报告（HTML / Markdown）
          </div>
        </div>
        <ExternalLink className="size-4 text-muted-foreground shrink-0" />
      </button>

      {/* 折叠/展开切换（独立触发区，避免与"打开报告"冲突） */}
      <div className="flex items-center justify-end px-3 pb-2 -mt-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors px-1.5 py-0.5"
        >
          详情
          <ChevronDown
            className={cn("size-3.5 transition-transform shrink-0", open && "rotate-180")}
          />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="px-4 pb-3 border-t border-border/60 bg-muted/20">
              <div className="grid grid-cols-2 gap-2 py-2">
                <div>
                  <div className="text-[10px] text-muted-foreground">引用来源</div>
                  <div className="text-sm font-medium text-foreground">
                    {payload.sourceUrls.length} 条
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-muted-foreground">报告长度</div>
                  <div className="text-sm font-medium text-foreground">
                    {Math.max(1, Math.round(payload.synthesis.length / 100))} × 100 字
                  </div>
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={handleOpenReport} className="w-full">
                <Telescope className="size-3.5 mr-1" />
                恢复并打开报告
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
