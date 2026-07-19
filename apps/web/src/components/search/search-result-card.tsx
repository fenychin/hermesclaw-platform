/**
 * SearchResultCard — 搜索结果卡片组件
 *
 * Phase 2.4: 展示单个搜索结果（来源 URL + 标题 + 摘要 + 相关性分数）。
 * 用于搜索结果列表和深度研究报告的引用展示。
 */

import { useState } from "react"
import { ExternalLink } from "lucide-react"
import { ExternalLinkGuardModal } from "@/components/common/external-link-guard"

export interface SearchResultItem {
  url: string
  title: string
  snippet: string
  score?: number
  publishedDate?: string
}

interface SearchResultCardProps {
  item: SearchResultItem
  /** 是否显示相关性分数 */
  showScore?: boolean
  /** 点击 URL 时的回调（默认新窗口打开） */
  onUrlClick?: (url: string) => void
}

export function SearchResultCard({
  item,
  showScore = true,
  onUrlClick,
}: SearchResultCardProps) {
  const [guardOpen, setGuardOpen] = useState(false)

  const handleUrlClick = () => {
    if (onUrlClick) {
      onUrlClick(item.url)
    } else {
      setGuardOpen(true)
    }
  }

  return (
    <div className="group relative rounded-lg border border-border bg-card p-3 transition-colors hover:bg-accent/50">
      {/* 标题 + 外链图标 */}
      <div className="mb-1.5 flex items-start gap-2">
        <h4 className="flex-1 text-sm font-medium leading-tight text-foreground line-clamp-2">
          {item.title}
        </h4>
        <button
          onClick={handleUrlClick}
          className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={`打开 ${item.url}`}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 摘要 */}
      <p className="mb-2 text-xs leading-relaxed text-muted-foreground line-clamp-3">
        {item.snippet}
      </p>

      {/* 底部：来源 URL + 相关性分数 + 发布日期 */}
      <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
        <span className="truncate" title={item.url}>
          {new URL(item.url).hostname}
        </span>
        {showScore && item.score !== undefined && (
          <>
            <span className="text-border">·</span>
            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
              {(item.score * 100).toFixed(0)}%
            </span>
          </>
        )}
        {item.publishedDate && (
          <>
            <span className="text-border">·</span>
            <span>{item.publishedDate}</span>
          </>
        )}
      </div>

      <ExternalLinkGuardModal
        isOpen={guardOpen}
        onClose={() => setGuardOpen(false)}
        onConfirm={() => {
          setGuardOpen(false)
          window.open(item.url, "_blank", "noopener,noreferrer")
        }}
        url={item.url}
      />
    </div>
  )
}

/**
 * SearchResultList — 搜索结果列表容器
 */
interface SearchResultListProps {
  items: SearchResultItem[]
  showScore?: boolean
  onUrlClick?: (url: string) => void
  /** 无结果时的提示文本 */
  emptyText?: string
}

export function SearchResultList({
  items,
  showScore = true,
  onUrlClick,
  emptyText = "暂无搜索结果",
}: SearchResultListProps) {
  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        {emptyText}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {items.map((item, index) => (
        <SearchResultCard
          key={`${item.url}-${index}`}
          item={item}
          showScore={showScore}
          onUrlClick={onUrlClick}
        />
      ))}
    </div>
  )
}
