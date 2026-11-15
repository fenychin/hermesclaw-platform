'use client'

import React, { useState } from 'react'
import {
  ChevronDown,
  Clock,
  FileText,
  Check,
  Copy,
  ThumbsUp,
  ThumbsDown,
  Share2,
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  BookOpen,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { MarkdownRenderer } from '@/components/common/markdown-renderer'
import {
  extractDiffStats,
  extractDuration,
} from '@/lib/server/delivery-report-detector'
import { cn } from '@/lib/utils'

export interface DeliveryReportCardProps {
  content: string
  /** 可选：参考内容来源列表（如 trace 中的 dataSources），无则不渲染参考内容胶囊 */
  references?: Array<{ type: string; label: string; excerpt?: string }>
}

/**
 * 任务交付报告卡片
 * —— 用于渲染结构化技术交付内容（代码变更总结、审查报告等）
 *
 * 视觉层级（从上到下）：
 *   1. 顶部元数据胶囊行（参考内容 / 任务耗时）
 *   2. 分隔线
 *   3. 报告正文标题（H1）
 *   4. 分节内容（A/B/C 字母编号分节，复用 markdown-renderer）
 *   5. 文件变更统计卡片（若检测到 diff 统计）
 *   6. 底部状态与操作行
 */
export function DeliveryReportCard({ content, references }: DeliveryReportCardProps) {
  const duration = extractDuration(content)
  const diffStats = extractDiffStats(content)
  const hasReferences = references && references.length > 0

  const [copied, setCopied] = useState(false)
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy report: ', err)
    }
  }

  return (
    <div
      data-testid="delivery-report-card"
      className="w-full min-w-0 flex flex-col gap-3 text-sm leading-relaxed text-foreground break-words"
    >
      {/* ========== 1. 顶部元数据胶囊行 ========== */}
      <div className="flex items-center flex-wrap gap-2" data-testid="report-meta-chips">
        {/* 参考内容胶囊（若有） */}
        {hasReferences && (
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-testid="references-trigger"
                  className="inline-flex items-center gap-1 bg-muted hover:bg-muted/70 text-muted-foreground rounded-full px-3 py-1 text-xs transition-colors cursor-pointer"
                  aria-label="查看参考内容"
                />
              }
            >
              <BookOpen className="size-3" />
              <span>参考内容</span>
              <ChevronDown className="size-3" />
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={4}>
              <div className="flex flex-col gap-2 max-w-sm">
                <div className="text-xs font-medium text-foreground">引用来源 ({references!.length})</div>
                {references!.map((ref, idx) => (
                  <div key={idx} className="rounded-md border border-border/60 bg-background/60 px-2 py-1.5 text-xs">
                    <div className="flex items-center gap-1.5 mb-0.5">
                      <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{ref.type}</Badge>
                      <span className="font-medium text-foreground truncate">{ref.label}</span>
                    </div>
                    {ref.excerpt && (
                      <p className="text-muted-foreground leading-relaxed text-[11px]">{ref.excerpt}</p>
                    )}
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}

        {/* 任务耗时胶囊（若有） */}
        {duration && (
          <Popover>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-testid="duration-trigger"
                  className="inline-flex items-center gap-1 bg-muted hover:bg-muted/70 text-muted-foreground rounded-full px-3 py-1 text-xs transition-colors cursor-pointer"
                  aria-label="查看任务耗时"
                />
              }
            >
              <Clock className="size-3" />
              <span>任务耗时 {duration}</span>
              <ChevronDown className="size-3" />
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={4}>
              <div className="flex flex-col gap-1 text-xs">
                <div className="font-medium text-foreground">执行时间线</div>
                <div className="text-muted-foreground">总耗时：{duration}</div>
                {/* 若无详细时间线数据，仅展示总耗时 */}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>

      {/* ========== 2. 分隔线 ========== */}
      <Separator className="my-1" />

      {/* ========== 3. 报告正文标题（H1） ========== */}
      {/*
        报告正文标题由 MarkdownRenderer 内部渲染（content 中的 # 标题），
        此处不额外渲染外层 H1，避免与 content 中的标题重复。
        若 content 无 H1 标题，则由下方分节内容直接开始。
      */}

      {/* ========== 4. 分节内容（复用 markdown-renderer） ========== */}
      {/*
        完全复用 MarkdownRenderer 渲染 content，包括：
        - A/B/C 字母编号二级标题（## A. xxx）→ markdown-renderer 的 h2 样式
        - 表格（remark-gfm 支持）
        - 代码块（markdown-renderer 已有带语言标签 + 复制按钮的卡片样式）
        - 编号列表
      */}
      <div data-testid="report-body" className="prose prose-sm max-w-none">
        <MarkdownRenderer content={content} />
      </div>

      {/* ========== 5. 文件变更统计卡片（若检测到 diff 统计） ========== */}
      {diffStats && (
        <Card
          data-testid="diff-stats-card"
          size="sm"
          className="px-3 py-2.5 flex-row items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="size-4 text-muted-foreground shrink-0" />
            <span className="text-xs text-muted-foreground truncate">文件变更统计</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-xs font-mono text-success">
              +{diffStats.additions}
            </span>
            <span className="text-xs font-mono text-destructive">
              −{diffStats.deletions}
            </span>
            <ExternalLink className="size-3.5 text-muted-foreground hover:text-foreground transition-colors cursor-pointer" />
          </div>
        </Card>
      )}

      {/* ========== 6. 底部状态与操作行 ========== */}
      <Separator className="my-1" />
      {/* 2026-11-03 修复：底部状态徽章此前硬编码「任务完成」，轮询器把失败文案
          （如「研究交付任务已失败」）替换进 content 后仍显示绿色完成态，误导用户。
          现按 content 实际内容区分成功/失败。 */}
      {(() => {
        const isFailed = /已失败|任务失败|已取消/.test(content);
        return (
          <div className="flex items-center justify-between">
            <div
              className={cn(
                "flex items-center gap-1.5 text-xs",
                isFailed ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {isFailed ? (
                <AlertCircle className="size-3.5 text-destructive" />
              ) : (
                <CheckCircle2 className="size-3.5 text-success" />
              )}
              <span>{isFailed ? "任务失败" : "任务完成"}</span>
            </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            aria-label="复制报告"
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors cursor-pointer"
          >
            {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setFeedback(feedback === 'up' ? null : 'up')}
            aria-label="点赞"
            className={cn(
              "p-1.5 rounded-md transition-colors cursor-pointer",
              feedback === 'up'
                ? "text-success bg-success/10"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
            )}
          >
            <ThumbsUp className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setFeedback(feedback === 'down' ? null : 'down')}
            aria-label="点踩"
            className={cn(
              "p-1.5 rounded-md transition-colors cursor-pointer",
              feedback === 'down'
                ? "text-destructive bg-destructive/10"
                : "text-muted-foreground hover:text-foreground hover:bg-muted/50",
            )}
          >
            <ThumbsDown className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="分享"
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors cursor-pointer"
          >
            <Share2 className="size-3.5" />
          </button>
            </div>
          </div>
        );
      })()}
    </div>
  )
}
