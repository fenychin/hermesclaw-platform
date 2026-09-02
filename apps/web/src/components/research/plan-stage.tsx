"use client"

/**
 * Stage 2: Plan（方案拟定）
 *
 * UX 形态（Gemini 截图复刻）：
 * - 顶部：方案摘要 + 预计耗时
 * - 中间：章节大纲（outline）列表 + 候选来源（candidateSources）卡片网格
 * - 底部：[修改方案] [开始研究]
 */

import { useEffect, useState, useCallback } from "react"
import {
  FileText,
  Clock,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  Loader2,
  CheckCircle2,
  BookOpen,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { fetchWithWorkspace, safeParseJsonResponse } from "@/lib/api-client"
import type { PlanResponse, ClarifyAnswer } from "@orrix/agent-os/event-contracts"

const CATEGORY_LABEL: Record<string, { label: string; color: string }> = {
  official: { label: "官方", color: "bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  research: { label: "研究", color: "bg-purple-500/10 text-purple-700 dark:text-purple-300" },
  news: { label: "媒体", color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  industry: { label: "行业", color: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  market_data: { label: "数据", color: "bg-rose-500/10 text-rose-700 dark:text-rose-300" },
}

export function PlanStage() {
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const model = useResearchStudioStore((s) => s.session?.model)
  const answers = useResearchStudioStore((s) => s.session?.clarification?.answers ?? [])
  const plan = useResearchStudioStore((s) => s.session?.plan)
  const setPlan = useResearchStudioStore((s) => s.setPlan)
  const setStage = useResearchStudioStore((s) => s.setStage)

  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // 把 ClarifyAnswer[] 序列化成答案摘要，作为后端 plan 路由的参考
  const answersForBackend = useCallback(
    () =>
      answers.map<ClarifyAnswer>((a) => ({
        questionId: a.questionId,
        selectedOptionIds: a.selectedOptionIds,
        freeText: a.freeText,
      })),
    [answers],
  )

  const requestPlan = useCallback(
    async (useExistingAnswers: ClarifyAnswer[]) => {
      if (loading) return
      setLoading(true)
      setErrorMsg(null)
      try {
        const res = await fetchWithWorkspace("/api/search/research/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            topic,
            answers: useExistingAnswers,
            planMode: "standard",
            ...(model ? { model } : {}),
          }),
        })
        const json = (await safeParseJsonResponse(
          res,
          "research/plan",
        )) as { success: boolean; data?: PlanResponse; error?: string } & Record<string, unknown>
        if (!res.ok || !json.success || !json.data) {
          const err = json.error || `HTTP ${res.status}`
          setErrorMsg(err)
          toast.error("无法生成研究方案", { description: err })
          return
        }
        setPlan(json.data as PlanResponse)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorMsg(msg)
        toast.error("网络错误", { description: msg })
      } finally {
        setLoading(false)
      }
    },
    [topic, model, loading, setPlan],
  )

  // 首次进入时自动拉取方案
  useEffect(() => {
    if (!plan && !loading && !errorMsg) {
      void requestPlan(answersForBackend())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (loading && !plan) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[300px] p-8">
        <Loader2 className="size-7 text-primary animate-spin mb-3" />
        <div className="text-sm text-muted-foreground">AI 助手正在拟定研究方案…</div>
        <div className="text-xs text-muted-foreground/70 mt-1">
          拆解章节大纲 + 寻找候选来源
        </div>
      </div>
    )
  }

  if (errorMsg && !plan) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[300px] p-8 text-center">
        <div className="text-sm text-destructive mb-3 max-w-md">{errorMsg}</div>
        <Button variant="outline" size="sm" onClick={() => requestPlan(answersForBackend())}>
          <RefreshCw className="size-3.5 mr-1" />
          重试
        </Button>
      </div>
    )
  }

  if (!plan) {
    return null
  }

  return (
    <div className="flex flex-col">
      {/* 顶部：方案摘要 + 预计耗时 */}
      <div className="px-5 py-4 border-b border-border/60 bg-gradient-to-b from-primary/5 to-transparent">
        <div className="flex items-start gap-2 mb-2">
          <BookOpen className="size-4 text-primary mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-foreground">研究方案</div>
            <div className="text-sm text-foreground/80 mt-1.5 leading-relaxed">
              {plan.summary}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 mt-2.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3.5" />
            预计 {Math.round(plan.estimatedDurationSeconds / 60)} 分钟
          </span>
          <span className="inline-flex items-center gap-1">
            <FileText className="size-3.5" />
            {plan.outline.length} 个章节
          </span>
          <span className="inline-flex items-center gap-1">
            <ExternalLink className="size-3.5" />
            {plan.candidateSources.length} 个候选来源
          </span>
        </div>
      </div>

      {/* 研究大纲 */}
      <div className="px-5 py-4">
        <div className="text-xs font-medium text-muted-foreground mb-2 uppercase tracking-wide">
          研究大纲
        </div>
        <div className="space-y-3">
          {plan.outline.map((section, i) => (
            <div
              key={section.sectionId}
              className="rounded-lg border border-border bg-card p-3"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <span className="inline-flex items-center justify-center size-5 rounded-full bg-primary/10 text-primary text-xs font-semibold shrink-0">
                  {i + 1}
                </span>
                <div className="text-sm font-medium text-foreground">{section.title}</div>
              </div>
              <ul className="ml-7 space-y-0.5">
                {section.bullets.map((b, j) => (
                  <li key={j} className="text-xs text-muted-foreground leading-relaxed">
                    · {b}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {/* 候选来源 */}
      <div className="px-5 pb-4">
        <div className="text-xs font-medium text-muted-foreground mb-2 uppercase tracking-wide">
          拟研究来源
        </div>
        <div className="grid grid-cols-1 gap-2">
          {plan.candidateSources.map((src) => {
            const meta = CATEGORY_LABEL[src.category]
            return (
              <a
                key={src.url}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-start gap-2.5 p-2.5 rounded-md border border-border bg-card hover:bg-accent/50 transition-colors"
              >
                <div className="size-7 rounded-md bg-muted flex items-center justify-center shrink-0 text-xs font-bold text-muted-foreground">
                  {src.title.slice(0, 1)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span className="text-sm font-medium text-foreground line-clamp-1">
                      {src.title}
                    </span>
                    {meta && (
                      <Badge variant="secondary" className={cn("text-[10px] h-4", meta.color)}>
                        {meta.label}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground line-clamp-2">
                    {src.snippet}
                  </div>
                  <div className="text-[10px] text-muted-foreground/70 mt-0.5 truncate">
                    {(() => {
                      try {
                        return new URL(src.url).hostname
                      } catch {
                        return src.url
                      }
                    })()}
                  </div>
                </div>
                <ExternalLink className="size-3.5 text-muted-foreground shrink-0 mt-0.5" />
              </a>
            )
          })}
        </div>
      </div>

      {/* 底部：修改方案 + 开始研究 */}
      <div className="sticky bottom-0 flex items-center justify-end gap-2 px-5 py-3 border-t border-border bg-card">
        <Button
          variant="outline"
          size="sm"
          onClick={() => requestPlan(answersForBackend())}
          disabled={loading}
        >
          <RefreshCw className={cn("size-3.5 mr-1", loading && "animate-spin")} />
          重新生成方案
        </Button>
        <Button size="sm" onClick={() => setStage("stream")}>
          <CheckCircle2 className="size-3.5 mr-1" />
          开始研究
          <ChevronRight className="size-3.5 ml-1" />
        </Button>
      </div>
    </div>
  )
}
