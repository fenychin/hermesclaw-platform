"use client"

/**
 * MemoryRevisionPanel —— MemoryPolicy 配置 + MemoryRevision 列表展示
 *
 * 功能：
 * 1. 展示当前 topK 值（可编辑 slider，范围 1-50）
 * 2. retrievalStrategy 下拉（hybrid / semantic / keyword）
 * 3. 每条 MemoryRevision 展示：content preview、token count、source agent、createdAt
 * 4. 修改 topK 提交后显示 auditTraceId
 * 5. topK > 30 时显示审批提示（v3.44.03-dev：对齐 Supermemory 契约 max=50）
 *
 * 三域归属：Hermes 控制域（§8.2 /brain 独立管道）
 */
import { useState } from "react"
import {
  Settings2,
  Loader2,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Hash,
  Calendar,
  User,
  Shield,
  CheckCircle2,
  RefreshCw,
} from "lucide-react"
import { EmptyState } from "@/components/common/empty-state"
import { SkeletonCard } from "@/components/common/skeleton-card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectList,
  SelectItem,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import {
  useMemoryPolicy,
  useUpdateMemoryPolicy,
  type MemoryRevisionItem,
} from "@/hooks/use-memory-policy"

// ==============================
// 常量
// ==============================

const TOPK_MIN = 1
const TOPK_MAX = 50
const TOPK_APPROVAL_THRESHOLD = 30

const STRATEGY_LABELS: Record<string, string> = {
  hybrid: "混合检索",
  semantic: "语义检索",
  keyword: "关键词检索",
}

// ==============================
// 子组件：MemoryRevisionCard
// ==============================

interface RevisionCardProps {
  revision: MemoryRevisionItem
}

function RevisionCard({ revision }: RevisionCardProps) {
  const [expanded, setExpanded] = useState(false)

  const timeStr = new Date(revision.createdAt).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })

  return (
    <div
      className="rounded-lg border border-border bg-card p-3 transition-colors hover:border-brand/30"
    >
      {/* 头部行 */}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start gap-2 text-left"
      >
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 mt-0.5 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 mt-0.5 text-muted-foreground" />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="text-xs font-mono bg-brand/10 text-brand px-1.5 h-5 inline-flex items-center rounded">
              v{revision.version}
            </span>
            <span className="text-xs text-muted-foreground truncate">{revision.summary}</span>
          </div>
          {/* content preview */}
          {!expanded && (
            <p className="text-xs text-muted-foreground line-clamp-1 leading-relaxed">
              {revision.content}
            </p>
          )}
        </div>
      </button>

      {/* 展开后完整 content */}
      {expanded && (
        <div className="mt-2 ml-6 space-y-2">
          <div className="rounded-md bg-accent/30 p-2.5">
            <p className="text-xs text-foreground whitespace-pre-wrap leading-relaxed">
              {revision.content}
            </p>
          </div>
          {revision.reason && (
            <p className="text-[10px] text-hint">
              变更原因：{revision.reason}
            </p>
          )}
        </div>
      )}

      {/* 元数据行 */}
      <div className="flex items-center gap-3 mt-2 ml-6 text-[10px] text-hint">
        <span className="inline-flex items-center gap-1">
          <User className="size-2.5" />
          {revision.source}
        </span>
        <span className="inline-flex items-center gap-1">
          <Hash className="size-2.5" />
          {revision.tokenCount} tokens
        </span>
        <span className="inline-flex items-center gap-1">
          <Calendar className="size-2.5" />
          {timeStr}
        </span>
      </div>
    </div>
  )
}

// ==============================
// 主组件
// ==============================

interface MemoryRevisionPanelProps {
  /** 当前 workspaceId,必传(P1-9 修复:移除 "default" 默认值,避免跨 workspace 缓存污染) */
  workspaceId: string
}

export function MemoryRevisionPanel({ workspaceId }: MemoryRevisionPanelProps) {
  const { data, isLoading, error, refetch } = useMemoryPolicy(workspaceId)
  const updateMutation = useUpdateMemoryPolicy()

  const [topK, setTopK] = useState<number>(20)
  const [retrievalStrategy, setRetrievalStrategy] = useState<string>("hybrid")
  const [lastAuditTraceId, setLastAuditTraceId] = useState<string | null>(null)
  const [lastApprovalId, setLastApprovalId] = useState<string | null>(null)
  const [initialized, setInitialized] = useState(false)

  // 从 API 数据初始化本地 state（仅首次加载）
  if (data && !initialized) {
    setTopK(data.policy.topK)
    setRetrievalStrategy(data.policy.retrievalStrategy)
    setInitialized(true)
  }

  const hasChanges =
    data && (topK !== data.policy.topK || retrievalStrategy !== data.policy.retrievalStrategy)

  const needsApproval = topK > TOPK_APPROVAL_THRESHOLD

  async function handleSave() {
    try {
      const result = await updateMutation.mutateAsync({
        topK,
        retrievalStrategy,
      })
      setLastAuditTraceId(result.auditTraceId)
      setLastApprovalId(result.approvalCheckpointId)

      if (result.approvalStatus === "pending_approval") {
        toast.warning(`topK > ${TOPK_APPROVAL_THRESHOLD}，已创建审批检查点`, {
          description: `审批 ID: ${result.approvalCheckpointId}`,
        })
      } else {
        toast.success("MemoryPolicy 已更新", {
          description: `auditTraceId: ${result.auditTraceId.slice(0, 8)}...`,
        })
      }
    } catch (err) {
      toast.error("更新失败", {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ==============================
  // 渲染
  // ==============================

  if (isLoading) {
    return (
      <div className="space-y-4">
        <SkeletonCard variant="card" />
        <SkeletonCard variant="card" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4">
        <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
        <div>
          <p className="text-sm text-destructive font-medium">加载失败</p>
          <p className="text-xs text-muted-foreground mt-1">
            {error instanceof Error ? error.message : "未知错误"}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => refetch()}
          >
            <RefreshCw className="size-3" />
            重试
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* 策略配置面板 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="flex items-center gap-2">
          <Settings2 className="size-4 text-brand" />
          <h3 className="text-sm font-semibold">MemoryPolicy 策略配置</h3>
          <Badge variant="outline" className="text-[10px] ml-auto">
            v{data?.policy.version}
          </Badge>
        </div>

        {/* topK Slider */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-foreground">topK 检索上限</label>
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "text-sm font-mono font-bold",
                  needsApproval ? "text-amber-600" : "text-brand",
                )}
              >
                {topK}
              </span>
              {needsApproval && (
                <Badge variant="outline" className="text-[9px] border-amber-500/40 text-amber-600 bg-amber-500/5">
                  <Shield className="size-2.5 mr-0.5" />
                  需审批
                </Badge>
              )}
            </div>
          </div>
          <input
            type="range"
            min={TOPK_MIN}
            max={TOPK_MAX}
            value={topK}
            onChange={(e) => setTopK(Number(e.target.value))}
            className="w-full h-1.5 bg-accent rounded-lg appearance-none cursor-pointer accent-brand"
          />
          <div className="flex justify-between text-[9px] text-hint">
            <span>{TOPK_MIN}</span>
            <span className="text-amber-500">{TOPK_APPROVAL_THRESHOLD}（审批阈值）</span>
            <span>{TOPK_MAX}</span>
          </div>
        </div>

        {/* retrievalStrategy 下拉 */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-foreground">检索策略</label>
          <Select
            value={retrievalStrategy}
            onValueChange={(val) => setRetrievalStrategy(val as string)}
          >
            <SelectTrigger className="w-full h-8 text-xs">
              <SelectValue placeholder="选择检索策略" />
            </SelectTrigger>
            <SelectContent>
              <SelectList>
                {Object.entries(STRATEGY_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectList>
            </SelectContent>
          </Select>
        </div>

        {/* TTL 信息（只读展示） */}
        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-border">
          <div className="text-[10px] text-hint">
            <span className="text-muted-foreground">短期 TTL：</span>
            {data?.policy.shortTermTtl}s
          </div>
          <div className="text-[10px] text-hint">
            <span className="text-muted-foreground">中期 TTL：</span>
            {data?.policy.midTermTtl}s
          </div>
        </div>

        {/* 保存按钮 */}
        <div className="flex items-center gap-2 pt-1">
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!hasChanges || updateMutation.isPending}
          >
            {updateMutation.isPending ? (
              <Loader2 className="size-3 animate-spin" />
            ) : null}
            保存策略
          </Button>
          {hasChanges && (
            <span className="text-[10px] text-hint">有未保存的变更</span>
          )}
        </div>

        {/* 提交后审计信息 */}
        {lastAuditTraceId && (
          <div className="flex items-start gap-2 rounded-md bg-emerald-500/5 border border-emerald-500/20 p-2.5">
            <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-[10px] text-emerald-700 font-medium">
                审计已记录
              </p>
              <p className="text-[9px] text-muted-foreground font-mono">
                traceId: {lastAuditTraceId}
              </p>
              {lastApprovalId && (
                <p className="text-[9px] text-amber-600 font-mono">
                  approval: {lastApprovalId}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* MemoryRevision 列表 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Hash className="size-3.5 text-muted-foreground" />
            修订历史
            <Badge variant="outline" className="text-[10px]">
              {data?.revisions.length ?? 0}
            </Badge>
          </h3>
        </div>

        {(!data?.revisions || data.revisions.length === 0) ? (
          <EmptyState
            icon={Hash}
            title="暂无修订记录"
            description="记忆体变更后将在此显示修订历史"
          />
        ) : (
          <div className="space-y-2">
            {data.revisions.map((rev) => (
              <RevisionCard key={rev.id} revision={rev} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
