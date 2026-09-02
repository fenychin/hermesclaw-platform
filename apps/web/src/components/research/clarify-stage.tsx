"use client"

/**
 * Stage 1: Clarify（问题盘问）
 *
 * UX 形态（Gemini 截图复刻）：
 * - 顶部：用户原始 topic + 一行 "AI 助手想进一步确认"
 * - 中间：3-5 个 ClarifyCard（每题 2-4 选项，可多选 + 末尾文本框）
 * - 底部：[跳过] [下一步]（所有题答完才启用下一步）
 *
 * 三域边界：纯前端 + 调用 Next.js Route Handler（无 domain crossing）
 */

import { useEffect, useState, useCallback } from "react"
import { Sparkles, ChevronRight, SkipForward, Loader2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { useResearchStudioStore } from "@/stores/research-studio-store"
import { fetchWithWorkspace, safeParseJsonResponse } from "@/lib/api-client"
import type { ClarifyQuestion, ClarifyResponse, ClarifyAnswer } from "@orrix/agent-os/event-contracts"

// ─── 主组件 ──────────────────────────────────────────────────────

export function ClarifyStage() {
  const topic = useResearchStudioStore((s) => s.session?.topic ?? "")
  const model = useResearchStudioStore((s) => s.session?.model)
  const clarification = useResearchStudioStore((s) => s.session?.clarification)
  const setClarification = useResearchStudioStore((s) => s.setClarification)
  const setClarifyAnswers = useResearchStudioStore((s) => s.setClarifyAnswers)
  const setStage = useResearchStudioStore((s) => s.setStage)

  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // 拉取 Clarify 题目（首次进入 stage 或显式重新生成）
  const requestClarify = useCallback(
    async (forceRegenerate = false) => {
      if (loading) return
      if (!topic.trim()) return
      setLoading(true)
      setErrorMsg(null)
      try {
        const res = await fetchWithWorkspace("/api/search/research/clarify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ topic, ...(model ? { model } : {}) }),
        })
        const json = (await safeParseJsonResponse(
          res,
          "research/clarify",
        )) as { success: boolean; data?: ClarifyResponse; error?: string } & Record<string, unknown>
        if (!res.ok || !json.success || !json.data) {
          const err = json.error || `HTTP ${res.status}`
          setErrorMsg(err)
          toast.error("AI 助手暂时无法回应", { description: err })
          return
        }
        const data = json.data as ClarifyResponse
        setClarification({
          questions: data.questions,
          summary: data.summary,
          readyToPlan: data.readyToPlan,
        })
        if (data.readyToPlan) {
          toast.success("AI 助手已收集足够上下文，可直接拟定方案")
        }
        if (forceRegenerate) {
          // 重新生成时清空旧答案
          setClarifyAnswers([])
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorMsg(msg)
        toast.error("网络错误", { description: msg })
      } finally {
        setLoading(false)
      }
    },
    [topic, model, loading, setClarification, setClarifyAnswers],
  )

  // 首次进入时自动拉取
  useEffect(() => {
    if (!clarification && !loading && !errorMsg) {
      void requestClarify(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── 渲染分支 ───
  if (loading && !clarification) {
    return <ClarifyLoadingState />
  }

  if (errorMsg && !clarification) {
    return <ClarifyErrorState error={errorMsg} onRetry={() => requestClarify(false)} />
  }

  if (!clarification || clarification.questions.length === 0) {
    return <ClarifyLoadingState />
  }

  const answers = clarification.answers ?? []
  const allAnswered = clarification.questions.every((q) =>
    answers.some((a) => a.questionId === q.id && a.selectedOptionIds.length > 0),
  )

  return (
    <div className="flex flex-col">
      {/* 顶部：topic 回显 + 意图文案 */}
      <div className="px-5 py-4 border-b border-border/60 bg-gradient-to-b from-primary/5 to-transparent">
        <div className="flex items-start gap-2 mb-2">
          <Sparkles className="size-4 text-primary mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              AI 助手想进一步确认你的研究方向
            </div>
            <div className="text-xs text-muted-foreground mt-1 line-clamp-2">
              {clarification.summary}
            </div>
          </div>
        </div>
      </div>

      {/* 选择题列表 */}
      <div className="px-5 py-4 space-y-5">
        {clarification.questions.map((q, i) => (
          <ClarifyCard
            key={q.id}
            index={i + 1}
            question={q}
            selected={answers.find((a) => a.questionId === q.id)?.selectedOptionIds ?? []}
            freeText={answers.find((a) => a.questionId === q.id)?.freeText}
            onChange={(selectedIds, freeText) => {
              const next: ClarifyAnswer[] = [
                ...answers.filter((a) => a.questionId !== q.id),
                { questionId: q.id, selectedOptionIds: selectedIds, freeText },
              ]
              setClarifyAnswers(next)
            }}
          />
        ))}
      </div>

      {/* 自定义问题补充（3 题之外的第 4 项：自由文本，让用户补充研究方向） */}
      <div className="px-5 pb-4">
        <div className="flex items-center gap-2 mb-2">
          <span className="inline-flex items-center justify-center size-5 rounded-full bg-primary/10 text-primary text-xs font-semibold shrink-0">
            +
          </span>
          <div className="text-sm font-medium text-foreground">
            自定义补充（可选）
          </div>
          <div className="text-[11px] text-muted-foreground">
            除上述外，你还想研究什么？
          </div>
        </div>
        <textarea
          value={answers.find((a) => a.questionId === "__custom__")?.customText ?? ""}
          onChange={(e) => {
            const existing = answers.find((a) => a.questionId === "__custom__")
            const next = existing
              ? answers.map((a) => (a.questionId === "__custom__" ? { ...a, customText: e.target.value } : a))
              : [...answers, { questionId: "__custom__", selectedOptionIds: ["custom"], customText: e.target.value, freeText: e.target.value }]
            setClarifyAnswers(next)
          }}
          placeholder="例如：重点关注技术路线对比、或海外市场进入策略…"
          rows={3}
          className="w-full text-xs px-3 py-2 rounded-md border border-border bg-background text-foreground placeholder:text-muted-foreground resize-none focus:outline-none focus:border-primary/50"
          data-testid="clarify-custom-text"
        />
      </div>

      {/* 底部：跳过 + 下一步 */}
      <div className="sticky bottom-0 flex items-center justify-between gap-3 px-5 py-3 border-t border-border bg-card">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setStage("plan")}
          className="text-muted-foreground"
        >
          <SkipForward className="size-3.5 mr-1" />
          跳过盘问，直接进入方案
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => requestClarify(true)}
            disabled={loading}
          >
            <RefreshCw className={cn("size-3.5 mr-1", loading && "animate-spin")} />
            重新生成题目
          </Button>
          <Button
            size="sm"
            onClick={() => setStage("plan")}
            disabled={!allAnswered}
            title={allAnswered ? "进入方案阶段" : "请先回答所有问题"}
          >
            下一步：拟定方案
            <ChevronRight className="size-3.5 ml-1" />
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── 子组件：单个 ClarifyCard ────────────────────────────────────

function ClarifyCard({
  index,
  question,
  selected,
  freeText,
  onChange,
}: {
  index: number
  question: ClarifyQuestion
  selected: string[]
  freeText?: string
  onChange: (selectedIds: string[], freeText?: string) => void
}) {
  const handleOptionClick = (optionId: string) => {
    if (question.multiSelect) {
      const next = selected.includes(optionId)
        ? selected.filter((id) => id !== optionId)
        : [...selected, optionId]
      onChange(next, freeText)
    } else {
      onChange([optionId], freeText)
    }
  }

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      {/* 题目标题 */}
      <div className="flex items-start gap-2 mb-3">
        <span className="inline-flex items-center justify-center size-5 rounded-full bg-primary/10 text-primary text-xs font-semibold shrink-0">
          {index}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">{question.text}</div>
          {question.multiSelect && (
            <div className="text-[11px] text-muted-foreground mt-0.5">
              可多选
            </div>
          )}
        </div>
      </div>

      {/* 选项 */}
      <div className="space-y-1.5">
        {question.options.map((opt) => {
          const isSelected = selected.includes(opt.id)
          const isSuggested = question.suggestedOptionId === opt.id && !selected.length
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleOptionClick(opt.id)}
              className={cn(
                "w-full flex items-start gap-2 p-2.5 rounded-md border text-left transition-colors",
                isSelected
                  ? "border-primary bg-primary/10 text-foreground"
                  : isSuggested
                  ? "border-primary/40 bg-primary/5 text-foreground"
                  : "border-border bg-background hover:border-primary/30 hover:bg-accent/50",
              )}
            >
              <span
                className={cn(
                  "inline-flex items-center justify-center size-4 rounded-full border-2 shrink-0 mt-0.5",
                  isSelected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/40",
                )}
              >
                {isSelected && (
                  <span className="text-[10px] leading-none">✓</span>
                )}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm">{opt.label}</span>
                  {isSuggested && (
                    <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-primary/20 text-primary">
                      推荐
                    </span>
                  )}
                </div>
                {opt.hint && (
                  <div className="text-xs text-muted-foreground mt-0.5">{opt.hint}</div>
                )}
              </div>
            </button>
          )
        })}
      </div>

      {/* 自由文本补充 */}
      <div className="mt-2.5">
        <textarea
          value={freeText ?? ""}
          onChange={(e) => onChange(selected, e.target.value || undefined)}
          placeholder="其他补充（可选）"
          rows={2}
          className="w-full text-xs px-2.5 py-1.5 rounded-md border border-border bg-background text-foreground placeholder:text-muted-foreground resize-none focus:outline-none focus:border-primary/50"
        />
      </div>
    </div>
  )
}

// ─── 子状态：加载 / 错误 ──────────────────────────────────────────

function ClarifyLoadingState() {
  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[300px] p-8">
      <Loader2 className="size-7 text-primary animate-spin mb-3" />
      <div className="text-sm text-muted-foreground">AI 助手正在分析你的研究主题…</div>
    </div>
  )
}

function ClarifyErrorState({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[300px] p-8 text-center">
      <div className="text-sm text-destructive mb-3 max-w-md">{error}</div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="size-3.5 mr-1" />
        重试
      </Button>
    </div>
  )
}
