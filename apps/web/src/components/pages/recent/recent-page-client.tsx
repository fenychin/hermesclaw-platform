"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Clock,
  MessageSquare,
  CheckSquare,
  FolderKanban,
  File,
  Zap,
  ArrowRight,
  Filter,
  Loader2,
  Workflow,
  Plug,
  ShieldCheck,
  Monitor,
  Trash2,
  Search,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatTime } from "@/lib/date-utils";
import {
  useRecentRecords,
  matchTimeFilter,
  type RecentRecordEnriched,
  type TimeFilter,
} from "@/hooks/use-recent-records";
import { ScheduleStatusGroup } from "@/components/layout/schedule-status-group";
import type { RecentRecordItem } from "@/lib/api-client";

// ============================================================
// 类型定义
// ============================================================

/** 统合类型：与 api-client RecentRecordItem.type 一致 */
type RecentType = RecentRecordItem["type"];

/** 类型 → 图标、色值、标签、背景 */
const TYPE_CONFIG: Record<
  RecentType,
  { icon: typeof MessageSquare; color: string; bg: string; label: string }
> = {
  conversation: {
    icon: MessageSquare,
    color: "text-brand-blue",
    bg: "bg-brand-blue/10",
    label: "对话",
  },
  task: {
    icon: CheckSquare,
    color: "text-success",
    bg: "bg-success/10",
    label: "任务",
  },
  project: {
    icon: FolderKanban,
    color: "text-warning",
    bg: "bg-warning/10",
    label: "项目",
  },
  file: {
    icon: File,
    color: "text-muted-foreground",
    bg: "bg-muted",
    label: "文件",
  },
  upgrade: {
    icon: Zap,
    color: "text-brand",
    bg: "bg-brand/10",
    label: "升级建议",
  },
  workflow: {
    icon: Workflow,
    color: "text-brand-blue",
    bg: "bg-brand-blue/10",
    label: "工作流",
  },
  connector: {
    icon: Plug,
    color: "text-warning",
    bg: "bg-warning/10",
    label: "连接器",
  },
  approval: {
    icon: ShieldCheck,
    color: "text-success",
    bg: "bg-success/10",
    label: "审批",
  },
  system: {
    icon: Monitor,
    color: "text-muted-foreground",
    bg: "bg-muted",
    label: "系统",
  },
};

/** 是否是升级建议记录 */
function isUpgradeRecord(r: RecentRecordEnriched): boolean {
  return r.type === "upgrade";
}

/** 获取记录的可导航链接 */
function getRecordHref(record: RecentRecordEnriched): string {
  return record.href || "/workspace/chat";
}

// ============================================================
// 常量
// ============================================================

// v0.2 — 2026-07-21：时间分组从 4 档扩展为 5 档（新增"本月"）
const TIME_GROUPS = ["今天", "昨天", "本周", "本月", "更早"] as const;

const FILTER_TABS: { key: RecentType | "all"; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "conversation", label: "对话" },
  { key: "task", label: "任务" },
  { key: "project", label: "项目" },
  { key: "file", label: "文件" },
  { key: "upgrade", label: "升级建议" },
  { key: "workflow", label: "工作流" },
  { key: "connector", label: "连接器" },
  { key: "approval", label: "审批" },
];

// v0.2 — 新增"本月"时间筛选选项
const TIME_FILTERS: { key: TimeFilter; label: string }[] = [
  { key: "all", label: "全部时间" },
  { key: "today", label: "今天" },
  { key: "yesterday", label: "昨天" },
  { key: "week", label: "本周" },
  { key: "month", label: "本月" },
  { key: "earlier", label: "更早" },
];

/** v0.2 — 搜索输入防抖延迟（ms） */
const SEARCH_DEBOUNCE_MS = 300;

// ============================================================
// 组件
// ============================================================

export function RecentPageClient() {
  const [activeFilter, setActiveFilter] = useState<RecentType | "all">("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("all");
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();

  // v0.2 — 搜索状态
  // - searchInput: 用户输入框实时值
  // - debouncedSearch: 防抖后值（实际触发查询的）
  // - 从 URL ?q= 初始化
  const initialQ = searchParams.get("q") ?? "";
  const [searchInput, setSearchInput] = useState<string>(initialQ);
  const [debouncedSearch, setDebouncedSearch] = useState<string>(initialQ);

  // 防抖：300ms 后将输入值同步到 debouncedSearch
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // URL 同步：debouncedSearch 变化时更新 URL ?q=（不触发历史栈增长）
  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString());
    if (debouncedSearch) {
      params.set("q", debouncedSearch);
    } else {
      params.delete("q");
    }
    const newUrl = `/recent?${params.toString()}`;
    router.replace(newUrl, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  // 清空搜索
  const handleClearSearch = useCallback(() => {
    setSearchInput("");
    setDebouncedSearch("");
  }, []);

  // 跟踪哪个会话正在进行项目关联编辑
  const [editingConvId, setEditingConvId] = useState<string | null>(null);

  // URL ?types= 多选过滤：侧栏跳转过来时携带的预选 type
  // 治理型 type（workflow / connector / approval / system）即使出现在 URL 中也会被排除
  // 例：/recent?types=conversation,project → 仅展示对话 + 项目
  const allowedTypes = useMemo<Set<RecentType>>(() => {
    const raw = searchParams.get("types")?.split(",").map((s) => s.trim()).filter(Boolean);
    if (!raw || raw.length === 0) return new Set(); // 空集 = 不限制
    const VALID: RecentType[] = [
      "conversation", "task", "project", "file", "upgrade",
    ];
    const filtered = raw.filter((t): t is RecentType => VALID.includes(t as RecentType));
    return new Set(filtered);
  }, [searchParams]);

  // 获取所有项目列表用于转存选择
  const { data: projectsData } = useQuery({
    queryKey: ["all-projects"],
    queryFn: async () => {
      const res = await fetch("/api/projects");
      if (!res.ok) throw new Error("获取项目列表失败");
      const json = await res.json();
      return json.data?.projects || json.projects || [];
    },
  });

  // 删除对话
  const handleDeleteConversation = async (convId: string) => {
    if (!confirm("确定要删除此历史对话吗？删除后该对话数据将不可恢复。")) return;
    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("删除对话失败");
      toast.success("历史对话已成功删除");
      queryClient.invalidateQueries({ queryKey: ["recent-records"] });
      queryClient.invalidateQueries({ queryKey: ["recent-conversations"] });
    } catch (err) {
      console.error(err);
      toast.error("删除对话失败，请重试");
    }
  };

  // 转存会话关联至特定项目空间
  const handleTransferConversation = async (convId: string, projectId: string) => {
    try {
      const res = await fetch(`/api/conversations/${convId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (!res.ok) throw new Error("转存失败");
      toast.success("对话已成功转存至选定的项目空间");
      queryClient.invalidateQueries({ queryKey: ["recent-records"] });
      queryClient.invalidateQueries({ queryKey: ["recent-conversations"] });
      window.dispatchEvent(new CustomEvent("conversation-saved"));
      setEditingConvId(null);
    } catch (err) {
      console.error(err);
      toast.error("转存失败，请重试");
    }
  };

  // TanStack Query：聚合最近记录，staleTime 30s
  // v0.2 — 透传 debouncedSearch 作为 searchTerm
  const {
    data: apiRecords = [],
    isLoading,
    isError,
  } = useRecentRecords("all", true, debouncedSearch || undefined);

  // 客户端侧按类型 + 时间筛选
  const allRecords = useMemo(() => {
    let filtered = apiRecords;

    // 1) URL ?types= 预选（侧栏跳转过来时携带的治理型过滤后白名单）
    if (allowedTypes.size > 0) {
      filtered = filtered.filter((r) => allowedTypes.has(r.type));
    }

    // 2) 用户手动选择的 tab
    if (activeFilter !== "all") {
      filtered = filtered.filter((r) => r.type === activeFilter);
    }

    // 3) 时间筛选
    if (timeFilter !== "all") {
      filtered = filtered.filter((r) => matchTimeFilter(r.timeGroup, timeFilter));
    }

    return filtered;
  }, [apiRecords, allowedTypes, activeFilter, timeFilter]);

  // 按时间组归组
  const groupedRecords = useMemo(() => {
    return TIME_GROUPS.map((group) => {
      const items = allRecords.filter((r) => r.timeGroup === group);
      items.sort(
        (a, b) =>
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      );
      return { group, items };
    }).filter((g) => g.items.length > 0);
  }, [allRecords]);

  return (
    <div className="flex flex-col h-full p-6">
      {/* 页头 */}
      <PageHeader title="最近" description="继续你的工作" />

      {/* 定时任务状态卡片（⏰ 分组） */}
      <div className="mb-4">
        <ScheduleStatusGroup
          href="/foreign-trade/schedules"
          label="定时任务"
        />
      </div>

      {/* v0.2 — 搜索输入框（带防抖 300ms + 清空按钮） */}
      <div className="mb-3">
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索对话标题、任务详情、项目名称..."
            className="w-full pl-10 pr-10 py-2 text-sm bg-background border border-border rounded-lg focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/30 transition-colors"
            aria-label="搜索最近记录"
          />
          {searchInput && (
            <button
              type="button"
              onClick={handleClearSearch}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground transition-colors"
              title="清空搜索"
              aria-label="清空搜索"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        {/* 搜索状态指示器 */}
        {debouncedSearch && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            正在搜索包含 <span className="font-medium text-foreground">「{debouncedSearch}」</span> 的记录
            {isLoading && (
              <span className="ml-1.5 inline-flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" />
                搜索中…
              </span>
            )}
          </p>
        )}
      </div>

      {/* 第一行：类型筛选 Tabs */}
      <div className="flex items-center gap-1 mb-3 overflow-x-auto">
        {FILTER_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveFilter(tab.key)}
            className={cn(
              "shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors",
              activeFilter === tab.key
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-accent",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 第二行：时间 + 行业筛选器 */}
      <div className="flex items-center gap-3 mb-5 flex-wrap">
        {/* 时间筛选 */}
        <div className="flex items-center gap-1">
          <Filter className="size-3.5 text-muted-foreground shrink-0" />
          <select
            value={timeFilter}
            onChange={(e) => setTimeFilter(e.target.value as TimeFilter)}
            className="text-xs bg-transparent border border-border rounded-lg px-2 py-1.5 text-muted-foreground hover:text-foreground focus:outline-none focus:border-primary cursor-pointer appearance-none"
          >
            {TIME_FILTERS.map((tf) => (
              <option key={tf.key} value={tf.key}>
                {tf.label}
              </option>
            ))}
          </select>
        </div>

        {/* 加载指示器 */}
        {isLoading && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            加载中…
          </span>
        )}
      </div>

      {/* 记录列表 */}
      <div className="flex-1 overflow-y-auto space-y-6">
        {isLoading && apiRecords.length === 0 ? (
          /* 首次加载中 */
          <div className="flex items-center justify-center py-20">
            <Loader2 className="size-6 text-muted-foreground animate-spin" />
          </div>
        ) : isError ? (
          /* API 错误兜底 */
          <EmptyState
            icon={Clock}
            title="加载失败"
            description="暂时无法获取最近记录，请稍后重试。"
          />
        ) : groupedRecords.length === 0 ? (
          /* 空结果 — 区分搜索态与无数据态 */
          <EmptyState
            icon={Clock}
            title={debouncedSearch ? "无匹配记录" : "暂无最近记录"}
            description={
              debouncedSearch
                ? `没有找到包含「${debouncedSearch}」的记录，请尝试其他关键词。`
                : "您的最近对话、任务、项目、文件或升级建议将显示在这里。"
            }
          />
        ) : (
          groupedRecords.map(({ group, items }) => (
            <section key={group}>
              {/* 分组标题 */}
              <h3 className="text-xs text-muted-foreground/60 font-medium mb-2 px-1 uppercase tracking-wide">
                {group}
              </h3>

              {/* 记录列表 */}
              <div className="space-y-0.5">
                {items.map((record, i) => {
                  const cfg = TYPE_CONFIG[record.type];
                  const Icon = cfg.icon;
                  const isUpgrade = isUpgradeRecord(record);
                  const href = getRecordHref(record);

                  const rowContent = (
                    <motion.div
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        duration: 0.15,
                        delay: i * 0.02,
                        ease: "easeOut",
                      }}
                      className={cn(
                        "relative flex items-center gap-3 p-3 rounded-xl hover:bg-accent transition-colors group",
                        isUpgrade && "border-l-2 border-l-warning pl-[10px]",
                      )}
                    >
                      {/* 类型图标容器（32px 圆形） */}
                      <div
                        className={cn(
                          "flex size-8 shrink-0 items-center justify-center rounded-full",
                          cfg.bg,
                        )}
                      >
                        <Icon className={cn("size-4", cfg.color)} />
                      </div>

                      {/* 中间：标题 + 来源 + trace 信息 */}
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">
                          {record.title}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
                          <span>{record.source}</span>
                          {/* workflowRunId — 可点击跳转到运行详情 */}
                          {record.workflowRunId ? (
                            <span
                              className="font-mono text-[10px] text-hint hover:text-brand-blue hover:underline cursor-pointer"
                              title={`workflowRunId: ${record.workflowRunId}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                                router.push(`/workspace/workflows/runs/${record.workflowRunId}`);
                              }}
                            >
                              run:{(record.workflowRunId as string).slice(-8)}
                            </span>
                          ) : null}
                          {/* traceId — 可点击跳转到审计日志 */}
                          <span
                            className="font-mono text-[10px] text-hint/60 hover:text-brand-blue hover:underline cursor-pointer"
                            title={`AuditLog traceId: ${record.traceId}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              router.push(`/workspace/settings?section=audit`);
                            }}
                          >
                            trace:{record.traceId.slice(-8)}
                          </span>
                          {isUpgrade && record.meta?.proposalId ? (
                            <span className="font-mono text-[10px] text-hint">
                              {record.meta.proposalId as string}
                            </span>
                          ) : null}
                        </p>
                      </div>

                      {/* 右侧：riskLevel / automationLevel 徽章 + 时间 + 操作 */}
                      <div className="flex items-center gap-4 shrink-0 justify-end min-w-[200px]">
                        {/* 风险与自动化等级徽章容器：固定宽度以确保对齐 */}
                        <div className="flex items-center gap-1.5 justify-end w-20 shrink-0">
                          {/* riskLevel 徽章 */}
                          {record.meta?.riskLevel ? (
                            <span
                              className={cn(
                                "shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border",
                                record.meta.riskLevel === "high"
                                  ? "bg-danger/10 text-danger border-danger/30"
                                  : record.meta.riskLevel === "medium"
                                    ? "bg-warning/10 text-warning border-warning/30"
                                    : "bg-success/10 text-success border-success/30",
                              )}
                              title={`风险等级: ${record.meta.riskLevel}`}
                            >
                              {(record.meta.riskLevel as string).slice(0, 1).toUpperCase()}
                            </span>
                          ) : (
                            // 占位符，防没有风险等级时徽章错位
                            <div className="w-5 h-4" />
                          )}

                          {/* automationLevel 徽章 */}
                          {record.meta?.automationLevel ? (
                            <span
                              className={cn(
                                "shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-muted text-muted-foreground",
                              )}
                              title={`自动化等级: ${record.meta.automationLevel}`}
                            >
                              {(record.meta.automationLevel as string)}
                            </span>
                          ) : (
                            // 占位符
                            <div className="w-6 h-4" />
                          )}
                        </div>

                        {/* 时间展示：固定宽度，右对齐 */}
                        <span className="text-xs text-muted-foreground w-16 text-right shrink-0 whitespace-nowrap">
                          {formatTime(record.timestamp, record.timeGroup)}
                        </span>

                        {/* 操作栏：固定宽度，右对齐 */}
                        <div className="w-24 flex justify-end shrink-0">
                          {record.type === "conversation" ? (
                            <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                              {/* 转存项目选择 */}
                              {editingConvId === record.targetId ? (
                                <select
                                  autoFocus
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                  }}
                                  onChange={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                    if (e.target.value) {
                                      handleTransferConversation(record.targetId, e.target.value);
                                    }
                                  }}
                                  onBlur={() => setEditingConvId(null)}
                                  className="text-xs bg-background border border-border rounded px-1.5 py-0.5 text-foreground focus:outline-none"
                                >
                                  <option value="">选择项目...</option>
                                  {projectsData?.map(
                                    (p: { id: string; title?: string; name?: string }) => (
                                      <option key={p.id} value={p.id}>
                                        {p.title || p.name}
                                      </option>
                                    ),
                                  )}
                                </select>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                    setEditingConvId(record.targetId);
                                  }}
                                  className="px-2 py-1 rounded-lg bg-card border border-border hover:bg-accent text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer select-none"
                                  title="转存至指定项目空间"
                                >
                                  <FolderKanban className="size-3 text-muted-foreground" />
                                  {record.projectId ? "重新关联" : "转存项目"}
                                </button>
                              )}

                              {/* 删除会话 */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  handleDeleteConversation(record.targetId);
                                }}
                                className="p-1.5 rounded-lg text-hint hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer select-none"
                                title="删除此历史对话"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          ) : isUpgrade ? (
                            <span
                              className={cn(
                                "flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-warning/10 text-warning opacity-0 group-hover:opacity-100 transition-opacity",
                              )}
                            >
                              <span>立即审批</span>
                              <ArrowRight className="size-3" />
                            </span>
                          ) : (
                            <span className="text-xs text-hint opacity-0 group-hover:opacity-100 transition-opacity">
                              查看 →
                            </span>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  );

                  return (
                    <Link
                      key={`${record.type}-${record.id}`}
                      href={href}
                      className="block cursor-pointer"
                    >
                      {rowContent}
                    </Link>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
