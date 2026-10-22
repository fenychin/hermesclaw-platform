import type { LucideIcon } from "lucide-react";
import {
  Sparkles,
  FolderKanban,
  Brain,
  Bot,
  Clock,
  Compass,
  Settings,
  Timer,
  ClipboardCheck,
  Library,
  Clapperboard,
  // 智慧大脑二级图标
  Database,
  Puzzle,
  Plug,
  PackageOpen,
  Store,
  Cable,
  Megaphone,
  Briefcase,
  Layers,
  Send,
  FlaskConical,
  ChartNoAxesColumn,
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
  /** 可见角色限制；未填 = 所有角色可见 */
  roles?: string[];
}

/** 一级主导航（左侧栏业务层）
 * —— 顺序：行动入口（新对话）→ 业务单元（空间）→ 控制面（自动化 / 智慧大脑）→ 结果回查（最近）
 * —— 业务层只放高频业务操作；治理/决策类入口（审批、设置）下沉至左下角决策层
 * —— 【审批】历史上曾放在主导航，因属决策层（拦截/放行/灰度提案），下移至 bottomNav
 * —— 【行业舆情】MVP 阶段技术指标未达标，暂时从主导航隐藏，避免影响用户体验。
 *    入口保留在右上角命令面板（⌘K）的"高级视图"分组中，作为后续迭代功能预留入口。
 *    后续达标后恢复到主导航：在 mainNav 中取消注释即可。
 */
export const mainNav: NavItem[] = [
  { href: "/workspace/chat", label: "新对话", icon: Sparkles, description: "快速发起需求、对话与任务的超级入口" },
  { href: "/projects", label: "空间", icon: FolderKanban, description: "面向客户 / 订单 / 市场的 AI 工作单元" },
  { href: "/workspace/automations", label: "自动化", icon: Timer, description: "定时任务、执行历史与任务模板的控制面" },
  { href: "/brain/agents", label: "智能体", icon: Bot, description: "管理 Orrix 数字员工 —— 查看、配置与监控智能体运行状态" },
  { href: "/brain/memory", label: "智慧大脑", icon: Brain, description: "记忆、技能与连接器的控制面中枢" },
  // 营销工作室：与「智慧大脑」同级的一级入口（位于智慧大脑下方，可展开下拉子菜单）
  { href: "/growth", label: "营销工作室", icon: Megaphone, description: "主动获客核心：工作台 / 模板库 / 项目管理 / 发布中心 / 复盘中心 / 流量监测" },
  // 营销工作室（原「内容工厂」更名；原「增长」降级：主动获客已迁入智能体板块的首选获客智能体 Hunter）
  // MVP 阶段暂时隐藏：技术指标未达标，避免影响用户体验
  { href: "/recent", label: "最近", icon: Clock, description: "继续最近的对话、项目、任务与文件" },
];

/**
 * 最近面板的二级导航：定时任务入口已迁移
 * —— 治理/过程态不外露到侧栏首屏
 * —— 定时任务入口移至 /recent 完整页 ScheduleStatusGroup（结果导向访问）
 * —— 二级导航保留为空数组，作为未来扩展位（如"我执行过的对话/项目"二级子集）
 */
export const recentNav: NavItem[] = [];

/** 左下角固定导航：决策层（拦截/放行/灰度提案 + 企业治理）
 * —— 顺序：审批（高频决策）→ 诊断罗盘（现场销售工具）→ 设置（企业治理底座）
 * —— 决策层仅放低频但关键的治理动作，避免与业务层高频操作争夺视觉权重
 */
export const bottomNav: NavItem[] = [
  { href: "/approvals", label: "审批", icon: ClipboardCheck, description: "任务拦截审批与 Harness 升级提案" },
  { href: "/diagnosis", label: "诊断罗盘", icon: Compass, description: "香港 4+X 数字员工企业定制诊断与实时方案工作台" },
  { href: "/settings", label: "设置", icon: Settings, description: "企业、团队、模型路由与升级审批" },
];

/** 营销工作室二级导航（与智慧大脑同级的一级入口；原版排版） */
export const growthNav: NavItem[] = [
  { href: "/growth", label: "工作台", icon: Briefcase, description: "营销工作室总览与内容生成入口" },
  { href: "/growth/templates", label: "模板库", icon: Layers, description: "插件模板资源库：选择模板复刻/生成" },
  { href: "/growth/projects", label: "项目管理", icon: FolderKanban, description: "营销项目与生成任务管理" },
  { href: "/growth/publishing", label: "发布中心", icon: Send, description: "发布审批、渠道导出与投放素材" },
  { href: "/growth/insights", label: "复盘中心", icon: FlaskConical, description: "数据回流、实验与复盘" },
  { href: "/growth/monitor", label: "流量监测", icon: ChartNoAxesColumn, description: "发布监控、异常预警与流量看板" },
];

/** 智慧大脑二级导航（PRD 9.2）
 * —— §L.18：协作看版 / topK 检索 / 自学习草稿 / Supermemory
 *   已从侧栏收回至【设置 → 智能体与集成】分组（settings/layout.tsx），
 *   合适时再提炼为独立分区；本数组暂保留以便回滚。
 * —— 插件 / 插件管理：外部插件市场与治理（插件以技能型注入 SkillRegistry，属智慧大脑技能面）
 *   插件管理不是独立导航项——它是插件市场的治理面（admin 专属），入口在插件市场页内
 *   （/plugins 页 PageHeader 的「管理」按钮，仅全局管理员可见；admin/layout.tsx 服务端兜底）。 */
export const brainNav: NavItem[] = [
  { href: "/knowledge", label: "记忆体", icon: Database, description: "短/中/长期三级记忆体统一控制面 · 版本溯源 · 命中统计" },
  { href: "/knowledge-hub", label: "知识中心", icon: Library, description: "企业知识如何被解析、授权、引用、评估并转化为可追责的 AI 行动" },
  { href: "/brain/skills", label: "技能", icon: Puzzle, description: "行业 / 岗位 / 自定义技能与版本管理" },
  { href: "/plugins", label: "插件", icon: Store, description: "外部插件市场：精选办公提效插件，一键安装为技能" },
  { href: "/brain/connectors", label: "连接器", icon: Plug, description: "邮箱、CRM、ERP 等连接器授权" },
  { href: "/brain/mcp", label: "MCP 服务", icon: Cable, description: "MCP Server 注册、能力探测与统一接入（治理面）" },
  { href: "/industry-packs", label: "行业包", icon: PackageOpen, description: "安装、激活与回滚 Industry Pack 行业插件" },
];
