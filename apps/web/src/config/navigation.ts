import type { LucideIcon } from "lucide-react";
import {
  Sparkles,
  FolderKanban,
  Brain,
  Clock,
  Settings,
  // 智慧大脑二级图标
  Database,
  Puzzle,
  Plug,
  PackageOpen,
  // §L.9 P0.3：Skills 自学习草稿
  FileEdit,
  // §L.10 B P1.3：记忆 topK 语义检索
  Search,
  // §L.12 C P2.3：Supermemory 集成状态
  Cloud,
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

/** 一级主导航（左侧栏主体，极简 4 项；设置已下沉至左下角）
 * —— 顺序：行动入口（新对话/项目） → 控制面（智慧大脑） → 结果回查（最近）
 * —— 把"最近"放在底部是因为展开后会产生多条对话/项目记录，置顶会挤压主入口
 */
export const mainNav: NavItem[] = [
  { href: "/workspace/chat", label: "新对话", icon: Sparkles, description: "快速发起需求、对话与任务的超级入口" },
  { href: "/projects", label: "空间", icon: FolderKanban, description: "面向客户 / 订单 / 市场的 AI 工作单元" },
  { href: "/brain/memory", label: "智慧大脑", icon: Brain, description: "记忆、技能与连接器的控制面中枢" },
  { href: "/recent", label: "最近", icon: Clock, description: "继续最近的对话、项目、任务与文件" },
];

/**
 * 最近面板的二级导航：定时任务入口已迁移
 * —— 治理/过程态不外露到侧栏首屏
 * —— 定时任务入口移至 /recent 完整页 ScheduleStatusGroup（结果导向访问）
 * —— 二级导航保留为空数组，作为未来扩展位（如"我执行过的对话/项目"二级子集）
 */
export const recentNav: NavItem[] = [];

/** 左下角固定导航：仅保留【设置】单一项
 * —— 【推荐奖励】与 TopBar 右上 AccountMenu popover 中重复，
 *    已从侧栏移除，保留为账号菜单中的二级入口
 */
export const bottomNav: NavItem[] = [
  { href: "/settings", label: "设置", icon: Settings, description: "企业、团队、模型路由与升级审批" },
];

/** 智慧大脑二级导航（PRD 9.2） */
export const brainNav: NavItem[] = [
  { href: "/knowledge", label: "记忆体", icon: Database, description: "短/中/长期三级记忆体统一控制面 · 版本溯源 · 命中统计" },
  // §L.10 批次 B P1.3：topK 语义检索入口
  { href: "/brain/memory-search", label: "topK 检索", icon: Search, description: "跨记忆体关键字 + 置信度评分检索（升级路径：向量检索）" },
  { href: "/brain/skills", label: "技能 Skill", icon: Puzzle, description: "行业 / 岗位 / 自定义技能与版本管理" },
  // §L.9 P0.3：Skills 自学习草稿审批入口（Agent 基于执行反馈自动提议）
  { href: "/brain/skill-drafts", label: "自学习草稿", icon: FileEdit, description: "Agent 基于执行反馈生成的技能升级草案审批面板" },
  { href: "/brain/connectors", label: "连接器 MCP", icon: Plug, description: "邮箱、CRM、ERP 等连接器授权" },
  // §L.12 批次 C P2.3：Supermemory 集成状态（M11.2 仅契约 + Stub）
  { href: "/brain/supermemory", label: "Supermemory", icon: Cloud, description: "第三方长期记忆同步层（M11.2 阶段 0% 实现）" },
  { href: "/industry-packs", label: "行业包", icon: PackageOpen, description: "安装、激活与回滚 Industry Pack 行业插件" },
];
