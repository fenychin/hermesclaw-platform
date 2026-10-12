/**
 * 时间格式化工具（共享）
 * —— recent-page-client / sidebar-recent / recent-panel 使用
 *
 * v0.2 — 2026-07-21
 *  - 时间分组从 4 档扩展为 5 档：今天 / 昨天 / 本周 / 本月 / 更早
 *  - "本周" 改为 ISO 周语义（本周一 00:00 至今），而非 rolling 7 天
 *  - "本月" 新增档位（本月 1 日 00:00 至今）
 *  - 超过本月的记录归为"更早"
 */

/** 时间组分类（v0.2 — 5 档） */
export type TimeGroup = "今天" | "昨天" | "本周" | "本月" | "更早";

/** 返回给定日期所在周的周一 00:00（本地时区） */
function startOfWeek(date: Date): Date {
  const day = date.getDay(); // 0=周日, 1=周一, ..., 6=周六
  const diffToMonday = day === 0 ? 6 : day - 1;
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - diffToMonday);
  return monday;
}

/** 根据时间戳推算时间组（v0.2 — 5 档，ISO 周语义） */
export function classifyTimeGroup(isoStr: string): TimeGroup {
  const now = new Date();
  const d = new Date(isoStr);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterdayStart = new Date(todayStart.getTime() - 86400000);
  if (d >= todayStart) return "今天";
  if (d >= yesterdayStart) return "昨天";
  const thisWeekStart = startOfWeek(now);
  if (d >= thisWeekStart) return "本周";
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  if (d >= thisMonthStart) return "本月";
  return "更早";
}

/** 相对时间格式化（中文） */
export function relativeTime(isoStr: string): string {
  const now = Date.now();
  const diffMs = now - new Date(isoStr).getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "昨天";
  if (diffDay < 7) return `${diffDay}天前`;
  return new Date(isoStr).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
}

/** 格式化时间显示（含星期几） */
export function formatTime(isoStr: string, timeGroup: string): string {
  const d = new Date(isoStr);
  const hours = d.getHours().toString().padStart(2, "0");
  const minutes = d.getMinutes().toString().padStart(2, "0");

  if (timeGroup === "今天") {
    return relativeTime(isoStr);
  }

  if (timeGroup === "昨天") {
    return `昨天 ${hours}:${minutes}`;
  }

  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const dayLabel = weekdays[d.getDay()];
  return `${dayLabel} ${hours}:${minutes}`;
}

/** 相对日期格式化（天级粒度，用于文件列表等场景） */
export function formatRelativeDay(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (diffDays < 7) return `${diffDays} 天前`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)} 周前`;

  const m = date.getMonth() + 1;
  const d = date.getDate();
  return `${m}月${d}日`;
}

/** 完整日期时间格式化（yyyy/M/d HH:mm） */
export function formatFullDateTime(iso: string): string {
  const date = new Date(iso);
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const h = date.getHours().toString().padStart(2, "0");
  const min = date.getMinutes().toString().padStart(2, "0");
  return `${y}/${m}/${d} ${h}:${min}`;
}

/** API 对话记录 → 统一 RecentRecord 结构 */
export interface ApiConversation {
  id: string;
  title: string;
  updatedAt: string;
}

export interface UnifiedRecentRecord {
  id: string;
  type: "conversation" | "task" | "project";
  title: string;
  timestamp: string;
  timeGroup: TimeGroup;
}
