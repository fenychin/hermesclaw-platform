'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { ChevronDown, CheckCircle2, XCircle, PauseCircle, Loader2, CircleDashed, Brain, Database, Cpu, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export interface ReasoningTracePanelProps {
  traceId?: string
  trace?: any // or ReasoningTrace
  defaultOpen?: boolean
  /** 流式过程中：trace 尚未完成时显示骨架态，不渲染分组徽章 */
  streaming?: boolean
}

// 简化的接口定义，用于组件内部渲染
interface TraceStep {
  id: string
  type: string
  status: 'running' | 'passed' | 'completed' | 'blocked' | 'fallback' | 'error' | 'pending'
  label: string
  reasoning?: string
  modelUsed?: string
  durationMs?: number
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
  dataSources?: TraceDataSource[]
}

interface TraceDataSource {
  type: 'memory' | 'skill' | 'connector' | 'policy' | 'knowledge'
  id: string
  label: string
  excerpt?: string
}

interface ReasoningTrace {
  traceId: string
  steps: TraceStep[]
}

// 分组定义：按 step.type 聚合
interface StepGroup {
  key: 'decision' | 'memory' | 'execution' | 'generation'
  label: string
  icon: React.ReactNode
  steps: TraceStep[]
}

function StatusIcon({ status }: { status: TraceStep['status'] }) {
  switch (status) {
    case 'running':
      return <Loader2 className="h-4 w-4 text-blue-500 animate-spin" />
    case 'passed':
    case 'completed':
      return <CheckCircle2 className="h-4 w-4 text-emerald-500" />
    case 'error':
      return <XCircle className="h-4 w-4 text-destructive" />
    case 'blocked':
    case 'fallback':
      return <PauseCircle className="h-4 w-4 text-amber-500" />
    case 'pending':
    default:
      return <CircleDashed className="h-4 w-4 text-muted-foreground" />
  }
}

/** 根据 step.type 分组（数据驱动：不存在的分组不渲染） */
function groupSteps(steps: TraceStep[]): StepGroup[] {
  const buckets: Record<StepGroup['key'], TraceStep[]> = {
    decision: [],
    memory: [],
    execution: [],
    generation: [],
  }
  for (const s of steps) {
    if (s.type === 'intent.parse' || s.type === 'model.route' || s.type === 'guardrail.check' || s.type === 'workflow.plan' || s.type === 'proposal.generate' || s.type === 'fallback.triggered') {
      buckets.decision.push(s)
    } else if (s.type === 'memory.recall') {
      buckets.memory.push(s)
    } else if (s.type === 'skill.select' || s.type === 'connector.call') {
      buckets.execution.push(s)
    } else if (s.type === 'llm.generate') {
      buckets.generation.push(s)
    } else {
      // 未知类型兜底归到"决策"组，避免丢失
      buckets.decision.push(s)
    }
  }

  const groupDefs: Array<Omit<StepGroup, 'steps'>> = [
    { key: 'decision', label: '决策', icon: <Cpu className="size-3" /> },
    { key: 'memory', label: '记忆检索', icon: <Database className="size-3" /> },
    { key: 'execution', label: '执行', icon: <Sparkles className="size-3" /> },
    { key: 'generation', label: '模型推理', icon: <Brain className="size-3" /> },
  ]

  return groupDefs
    .map((g) => ({ ...g, steps: buckets[g.key] }))
    .filter((g) => g.steps.length > 0)
}

/** 分组徽章副文案：根据分组类型计算命中条数 */
function getGroupBadgeSuffix(group: StepGroup): string {
  if (group.key === 'memory') {
    const hits = group.steps.reduce((acc, s) => acc + (s.dataSources?.length ?? 0), 0)
    return hits > 0 ? `命中 ${hits} 条` : `${group.steps.length} 步`
  }
  return `${group.steps.length} 步`
}

function DataSourceCard({ ds }: { ds: TraceDataSource }) {
  const excerpt = ds.excerpt ? (ds.excerpt.length > 80 ? ds.excerpt.slice(0, 80) + '…' : ds.excerpt) : null
  const typeLabel: Record<TraceDataSource['type'], string> = {
    memory: '记忆',
    skill: '技能',
    connector: '连接器',
    policy: '策略',
    knowledge: '知识',
  }
  return (
    <div
      data-testid="trace-datasource-card"
      className="rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs"
    >
      <div className="flex items-center gap-1.5 mb-0.5">
        <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
          {typeLabel[ds.type]}
        </Badge>
        <span className="font-medium text-foreground truncate">{ds.label}</span>
      </div>
      {excerpt && (
        <p className="text-muted-foreground leading-relaxed text-[11px]">{excerpt}</p>
      )}
    </div>
  )
}

function StepDetail({ step }: { step: TraceStep }) {
  return (
    <div className="ml-1 pl-3 border-l-2 border-border/50 flex flex-col gap-2 mt-0.5">
      <div className="flex items-center gap-2 flex-wrap">
        <StatusIcon status={step.status} />
        <span className="font-medium text-foreground">{step.label}</span>
        {step.durationMs !== undefined && (
          <span className="text-xs text-muted-foreground">
            {(step.durationMs / 1000).toFixed(1)}s
          </span>
        )}
        {step.modelUsed && (
          <Badge variant="outline" className="h-4 px-1.5 text-[10px] tracking-wider">
            {step.modelUsed}
          </Badge>
        )}
      </div>

      {step.reasoning && (
        <p className="text-muted-foreground leading-relaxed text-xs">{step.reasoning}</p>
      )}

      {step.inputs && Object.keys(step.inputs).length > 0 && (
        <details className="group/details2 rounded-md">
          <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground list-none flex items-center gap-1">
            <ChevronDown className="size-3 transition-transform group-open/details2:rotate-180" />
            输入
          </summary>
          <pre className="mt-1 ml-4 p-2 rounded bg-muted/40 text-[10px] text-muted-foreground overflow-x-auto max-w-full">
            {JSON.stringify(step.inputs, null, 2)}
          </pre>
        </details>
      )}

      {step.outputs && Object.keys(step.outputs).length > 0 && (
        <details className="group/details3 rounded-md">
          <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground list-none flex items-center gap-1">
            <ChevronDown className="size-3 transition-transform group-open/details3:rotate-180" />
            输出
          </summary>
          <pre className="mt-1 ml-4 p-2 rounded bg-muted/40 text-[10px] text-muted-foreground overflow-x-auto max-w-full">
            {JSON.stringify(step.outputs, null, 2)}
          </pre>
        </details>
      )}

      {step.dataSources && step.dataSources.length > 0 && (
        <div className="flex flex-col gap-1.5 mt-1">
          <span className="text-[11px] text-muted-foreground">数据来源：</span>
          {step.dataSources.map((ds, idx) => (
            <DataSourceCard key={ds.id || idx} ds={ds} />
          ))}
        </div>
      )}
    </div>
  )
}

function GroupSection({ group }: { group: StepGroup }) {
  const [open, setOpen] = useState(false)
  const badgeSuffix = getGroupBadgeSuffix(group)

  // Badge 颜色策略：
  // - 全部 passed → secondary（中性）
  // - 含 error → destructive（警告色）
  // - 含 fallback/blocked → outline + amber 文字（醒目非警告）
  // - 含 running → secondary + blue 文字
  const hasError = group.steps.some((s) => s.status === 'error')
  const hasFallback = group.steps.some((s) => s.status === 'fallback' || s.status === 'blocked')
  const hasRunning = group.steps.some((s) => s.status === 'running')

  const badgeClassName = cn(
    'h-5 px-2 text-[11px]',
    hasError
      ? 'bg-destructive/10 text-destructive border-destructive/20'
      : hasFallback
        ? 'bg-amber-500/10 text-amber-600 border-amber-500/30'
        : hasRunning
          ? 'bg-blue-500/10 text-blue-600 border-blue-500/30'
          : 'bg-secondary text-secondary-foreground border-border',
  )

  return (
    <details
      data-testid="trace-group"
      data-group-key={group.key}
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      onClick={(e) => {
        // summary 点击时切换 state（兼容 jsdom 不派发 toggle 事件的情况）
        if (e.target instanceof HTMLElement && e.target.tagName === "SUMMARY") {
          setOpen((prev) => !prev);
        }
      }}
      className="group rounded-md border border-border/60 bg-background overflow-hidden"
    >
      <summary
        className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors list-none [&::-webkit-details-marker]:hidden"
        aria-expanded={open}
      >
        <ChevronDown
          className={cn(
            'size-3.5 text-muted-foreground transition-transform',
            open ? 'rotate-180' : 'rotate-0',
          )}
        />
        <span className="text-muted-foreground">{group.icon}</span>
        <span className="text-xs font-medium text-foreground">{group.label}</span>
        <Badge variant="outline" className={badgeClassName}>
          {badgeSuffix}
        </Badge>
      </summary>
      {open && (
        <div className="px-3 py-2.5 border-t border-border/50 bg-muted/10 space-y-3">
          {group.steps.map((step) => (
            <StepDetail key={step.id} step={step} />
          ))}
        </div>
      )}
    </details>
  )
}

export function ReasoningTracePanel({ traceId, trace: initialTrace, defaultOpen = false, streaming = false }: ReasoningTracePanelProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [trace, setTrace] = useState<ReasoningTrace | null>(initialTrace || null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialTrace) {
      setTrace(initialTrace)
    }
  }, [initialTrace])

  useEffect(() => {
    if (isOpen && !trace && traceId && !loading && !error) {
      let isMounted = true
      setLoading(true)

      fetch(`/api/reasoning-traces/${traceId}`)
        .then(res => res.json())
        .then(data => {
          if (!isMounted) return
          if (data.success) {
            setTrace(data.data)
          } else {
            setError(data.error || 'Failed to load trace')
          }
        })
        .catch(err => {
          if (isMounted) setError(err.message)
        })
        .finally(() => {
          if (isMounted) setLoading(false)
        })

      return () => { isMounted = false }
    }
  }, [isOpen, traceId, trace, loading, error])

  const groups = useMemo(() => {
    if (!trace?.steps) return []
    return groupSteps(trace.steps)
  }, [trace])

  // 流式骨架态：trace 尚未完成，不渲染分组徽章
  if (streaming) {
    return (
      <div
        data-testid="trace-streaming-skeleton"
        className="rounded-md border border-border/60 bg-background/50 p-3 space-y-2"
        aria-label="推理进行中"
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          <span>推理中…</span>
        </div>
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    )
  }

  return (
    <div
      data-testid="reasoning-trace-panel"
      className="border border-border rounded-md bg-background text-sm text-foreground overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-label="切换 AI 推理过程"
        className="flex items-center w-full px-3 py-2 text-left font-medium text-muted-foreground hover:bg-muted/50 focus:outline-none transition-colors"
      >
        {isOpen ? <ChevronDown className="h-4 w-4 mr-2" /> : <ChevronDown className="h-4 w-4 mr-2 -rotate-90" />}
        查看 AI 推理过程
        {trace?.steps && trace.steps.length > 0 && (
          <Badge variant="outline" className="ml-2 h-4 px-1.5 text-[10px]">
            {groups.length} 组 · {trace.steps.length} 步
          </Badge>
        )}
      </button>

      {isOpen && (
        <div className="p-3 border-t border-border bg-muted/10 space-y-2">
          {loading && (
            <div className="space-y-3">
              <div className="h-3 bg-muted rounded animate-pulse w-3/4"></div>
              <div className="h-3 bg-muted rounded animate-pulse w-1/2"></div>
              <div className="h-3 bg-muted rounded animate-pulse w-5/6"></div>
            </div>
          )}

          {error && <div className="text-destructive text-xs">加载失败：{error}</div>}

          {trace && groups.length > 0 && (
            <div className="space-y-2" data-testid="trace-groups-container">
              {groups.map((g) => (
                <GroupSection key={g.key} group={g} />
              ))}
            </div>
          )}

          {trace && trace.steps.length === 0 && (
            <div className="text-muted-foreground italic text-xs">暂无推理步骤记录。</div>
          )}
        </div>
      )}
    </div>
  )
}
