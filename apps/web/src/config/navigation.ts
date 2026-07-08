import type { LucideIcon } from "lucide-react";
import {
  Sparkles,
  FolderKanban,
  Brain,
  Clock,
  Settings,
  Gift,
  Timer,
  // 智慧大脑二级图标
  Database,
  Puzzle,
  Plug,
  PackageOpen,
} from "lucide-react";

/** 单个导航项 */
export interface NavItem {
  /** 路由路径 */
  href: string;
  /** 中文显示名 */
  label: string;
  /** 图标 */
  icon: LucideIcon;
  /** 简短描述（用于 tooltip 与占位页） */
  description?: string;
}

/** 一级主导航（左侧栏主体，极简 5 项） */
export const mainNav: NavItem[] = [
  { href: "/workspace/chat", label: "新对话", icon: Sparkles, description: "快速发起需求、对话与任务的超级入口" },
  { href: "/recent", label: "最近", icon: Clock, description: "继续最近的对话、任务、项目与定时任务" },
  { href: "/projects", label: "项目", icon: FolderKanban, description: "面向客户 / 订单 / 市场的 AI 工作单元" },
  { href: "/brain/memory", label: "智慧大脑", icon: Brain, description: "记忆、技能与连接器的控制面中枢" },
  { href: "/settings", label: "设置", icon: Settings, description: "企业、团队、模型路由与升级审批" },
];

/** 最近面板二级导航 */
export const recentNav: NavItem[] = [
  { href: "/foreign-trade/schedules", label: "定时任务", icon: Timer, description: "用户级定时任务管理，创建与管理 Cron 调度" },
];

/** 左下角固定导航（只保留推荐奖励，设置已并入主导航） */
export const bottomNav: NavItem[] = [
  { href: "/rewards", label: "推荐奖励", icon: Gift, description: "在 HermesClaw 赚取积分的所有方式" },
];

/** 智慧大脑二级导航（PRD 9.2） */
export const brainNav: NavItem[] = [
  { href: "/knowledge", label: "记忆体", icon: Database, description: "短/中/长期三级记忆体统一控制面 · 版本溯源 · 命中统计" },
  { href: "/brain/skills", label: "技能 Skill", icon: Puzzle, description: "行业 / 岗位 / 自定义技能与版本管理" },
  { href: "/brain/connectors", label: "连接器 MCP", icon: Plug, description: "邮箱、CRM、ERP 等连接器授权" },
  { href: "/industry-packs", label: "行业包", icon: PackageOpen, description: "安装、激活与回滚 Industry Pack 行业插件" },
];
