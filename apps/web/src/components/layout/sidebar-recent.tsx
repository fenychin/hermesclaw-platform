"use client";

import { useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronDown, MessageSquare, FolderKanban, Zap, CheckSquare, File, Loader2, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useRecentRecords, type RecentRecordEnriched } from "@/hooks/use-recent-records";

/**
 * 最近面板（SidebarRecent，v0.2 版）
 *
 * v0.2 — 2026-07-21 变更：
 *  - 顶部新增搜索按钮（放大镜图标），点击跳转 `/recent?q=` 完整搜索页
 *  - DEFAULT_VISIBLE_COUNT 20 → 20（保留，折叠态显示）
 *  - MAX_EXPANDED_COUNT 20 → 30（展开态上限提升，配合后端 LIMIT 100→200）
 *  - 移除 USER_FACING_TYPES 客户端过滤逻辑（治理型过滤已统一到 API type 参数控制）
 *    ※ 保留 chip 筛选作为"侧栏首屏结果导向"的轻量过滤层
 *
 * 三域原则：治理/过程态不外露到首屏侧栏
 * —— 治理型记录（workflow/connector/approval/system）通过 API type=conversation|task|project|file|upgrade 控制
 * —— 默认仅显示前 20 条（折叠态）或 30 条（展开态）
 * —— 类型 chip 筛选：对话 / 任务 / 项目 / 文件 / 报告（默认：对话 + 项目）
 * —— "查看全部" 跳 /recent?types=... 仅带非治理型 types
 * —— 搜索按钮跳 /recent?q= 进入完整页搜索
 *
 * 定时任务入口已迁移至 /recent 完整页 ScheduleStatusGroup，
 * 不再在侧栏直接外露，符合"会话即交付"原则。
 */

const ICON_MAP: Record<string, typeof MessageSquare> = {
  conversation: MessageSquare,
  task: CheckSquare,
  project: FolderKanban,
  file: File,
  upgrade: Zap,
};

const COLOR_MAP: Record<string, string> = {
  conversation: "text-brand-blue",
  task: "text-success",
  project: "text-warning",
  file: "text-muted-foreground",
  upgrade: "text-brand",
};

const LABEL_MAP: Record<string, string> = {
  conversation: "对话",
  task: "任务",
  project: "项目",
  file: "文件",
  upgrade: "报告",
};

// ============================================================
// 常量
// ============================================================

/** 非治理型 type —— 治理型统一排除（workflow / connector / approval / system） */
const USER_FACING_TYPES = ["conversation", "task", "project", "file", "upgrade"] as const;
type UserFacingType = (typeof USER_FACING_TYPES)[number];

/**
 * chip 筛选 UI 配置（侧栏首屏仅暴露"对话 / 项目"两类）
 * —— 任务 / 文件 / 报告 隐藏在 /recent 完整页的二级筛选中
 * —— 符合"会话即交付"原则：首屏只露结果导向的两类
 */
const FILTER_CHIPS: { key: UserFacingType; label: string }[] = [
  { key: "conversation", label: "对话" },
  { key: "project", label: "项目" },
];

/** 默认 chip 选中：对话 + 项目（结果导向） */
const DEFAULT_ACTIVE_CHIPS: UserFacingType[] = ["conversation", "project"];

/** 折叠态默认展示条数（用户要求：向下展开可用显示 20 个记录） */
const DEFAULT_VISIBLE_COUNT = 20;

/** 展开态上限（v0.2 — 20 → 30，配合后端 LIMIT 100→200）
 *  —— 后端 max=200，前端再做一次硬截断，避免治理/过程型记录污染首屏
 *  —— 若实际记录 < 30 则全部展示
 */
const MAX_EXPANDED_COUNT = 30;

interface SidebarRecentProps {
  /** 侧栏是否折叠（collapsed=true 时仅显示图标入口） */
  collapsed: boolean;
}

// ============================================================
// 组件
// ============================================================

export function SidebarRecent({ collapsed }: SidebarRecentProps) {
  const t = useTranslations("shell");

  const typeLabels: Record<string, string> = {
    conversation: t("recent.types.conversation"),
    task: t("recent.types.task"),
    project: t("recent.types.project"),
    file: t("recent.types.file"),
    upgrade: t("recent.types.upgrade"),
  };

  // 拉取所有记录（含治理型），由本组件做客户端过滤
  const { data: apiRecords = [], isLoading, isError } = useRecentRecords("all");

  // 客户端侧第一步过滤：剔除治理型
  const userFacingRecords = useMemo<RecentRecordEnriched[]>(
    () => apiRecords.filter((r) => USER_FACING_TYPES.includes(r.type as UserFacingType)),
    [apiRecords]
  );

  // 类型 chip 选中态：默认对话 + 项目
  const [activeChips, setActiveChips] = useState<Set<UserFacingType>>(
    new Set(DEFAULT_ACTIVE_CHIPS)
  );

  // 折叠 / 展开状态（用户展开后才看到全部）
  const [isExpanded, setIsExpanded] = useState(false);

  const toggleChip = useCallback((key: UserFacingType) => {
    setActiveChips((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  // 客户端侧第二步过滤：按 chip 选中态
  const filteredRecords = useMemo<RecentRecordEnriched[]>(() => {
    if (activeChips.size === 0) return userFacingRecords;
    return userFacingRecords.filter((r) => activeChips.has(r.type as UserFacingType));
  }, [userFacingRecords, activeChips]);

  // 折叠态：前 3 条；展开态：最多 20 条（超出走"查看全部"跳 /recent）
  const visibleRecords = useMemo<RecentRecordEnriched[]>(
    () =>
      isExpanded
        ? filteredRecords.slice(0, MAX_EXPANDED_COUNT)
        : filteredRecords.slice(0, DEFAULT_VISIBLE_COUNT),
    [filteredRecords, isExpanded],
  );

  // 是否有被截断的记录（用于"查看全部"链接的可见性 / 提示）
  const isTruncated =
    isExpanded && filteredRecords.length > MAX_EXPANDED_COUNT;

  // "查看全部" 跳转 URL：拼接 types= query 参数
  const seeAllHref = useMemo(() => {
    const types = Array.from(activeChips.size > 0 ? activeChips : DEFAULT_ACTIVE_CHIPS).join(",");
    return `/recent?types=${types}`;
  }, [activeChips]);

  // 折叠态（侧栏收起）：仅图标入口
  if (collapsed) {
    return (
      <Link
        href="/recent"
        className="flex items-center justify-center rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        title={t("recent.title")}
      >
        <span className="text-base">🕐</span>
      </Link>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 px-2 select-none">
      {/* 标题 + 搜索按钮 + 折叠/展开指示 */}
      <div className="flex items-center justify-between w-full px-2 py-1">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors rounded-md flex-1"
        >
          <span className="inline-flex items-center gap-1.5">
            <span>{t("recent.title")}</span>
            {userFacingRecords.length > 0 && (
              <span className="rounded-full bg-accent/60 px-1.5 py-0.5 text-[10px] text-muted-foreground font-normal">
                {filteredRecords.length}
              </span>
            )}
          </span>
          <motion.span animate={{ rotate: isExpanded ? 0 : -90 }} transition={{ duration: 0.15 }}>
            <ChevronDown className="size-3" />
          </motion.span>
        </button>
        {/* v0.2 — 搜索按钮：跳转 /recent 进入完整搜索页 */}
        <Link
          href="/recent"
          className="ml-1 inline-flex items-center justify-center rounded-md p-1 text-muted-foreground/70 hover:text-foreground hover:bg-accent/60 transition-colors"
          title={t("recent.search")}
          aria-label={t("recent.search")}
        >
          <Search className="size-3.5" />
        </Link>
      </div>

      {/* 类型 chip 筛选：默认对话 + 项目
          —— 每个 chip 含可旋转的 ChevronDown，指示"激活 = 展开结果集"语义
          —— 未激活 = 收起（该类型记录不展示），激活 = 展开 */}
      <div className="flex items-center gap-1 px-1.5 flex-wrap">
        {FILTER_CHIPS.map((chip) => {
          const active = activeChips.has(chip.key);
          const chipLabel = typeLabels[chip.key] ?? chip.label;
          return (
            <button
              key={chip.key}
              type="button"
              onClick={() => toggleChip(chip.key)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors",
                active
                  ? "bg-primary/15 text-primary border border-primary/30"
                  : "bg-muted/30 text-muted-foreground border border-transparent hover:text-foreground hover:bg-muted/60"
              )}
              aria-expanded={active}
              aria-label={active ? t("recent.chipCollapse", { type: chipLabel }) : t("recent.chipExpand", { type: chipLabel })}
            >
              <span>{chipLabel}</span>
              <motion.span
                animate={{ rotate: active ? 0 : -90 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="inline-flex"
              >
                <ChevronDown className="size-2.5" />
              </motion.span>
            </button>
          );
        })}
      </div>

      {/* 记录列表 */}
      <div className="flex flex-col gap-0.5 min-h-0">
        {isLoading ? (
          <div className="flex items-center gap-1.5 px-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            <span>{t("recent.loading")}</span>
          </div>
        ) : isError ? (
          <div className="px-2 py-2 text-xs text-muted-foreground/70">{t("recent.loadFailed")}</div>
        ) : visibleRecords.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground/70">
            {activeChips.size === 0 ? t("recent.emptyAll") : t("recent.emptyFiltered")}
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {visibleRecords.map((r) => {
              const Icon = ICON_MAP[r.type] || MessageSquare;
              const color = COLOR_MAP[r.type] || "text-muted-foreground";
              const label = typeLabels[r.type] ?? LABEL_MAP[r.type] ?? r.type;
              return (
                <motion.div
                  key={r.id}
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.12 }}
                >
                  <Link
                    href={r.href || "/workspace/chat"}
                    className={cn(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
                      "hover:bg-accent/60 hover:text-foreground text-muted-foreground"
                    )}
                    title={r.title}
                  >
                    <Icon className={cn("size-3.5 shrink-0", color)} />
                    <span className="truncate flex-1">{r.title}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground/60">
                      {label}
                    </span>
                  </Link>
                </motion.div>
              );
            })}
          </AnimatePresence>
        )}
      </div>

      {/* 底部：查看全部链接（截断态提示剩余 N 条） */}
      {visibleRecords.length > 0 && (
        <Link
          href={seeAllHref}
          className="text-[10px] text-muted-foreground hover:text-foreground transition-colors px-2 py-1 rounded-md hover:bg-accent/40"
        >
          {isTruncated
            ? t("recent.seeAllMore", { count: filteredRecords.length - MAX_EXPANDED_COUNT })
            : t("recent.seeAll")}
        </Link>
      )}
    </div>
  );
}
