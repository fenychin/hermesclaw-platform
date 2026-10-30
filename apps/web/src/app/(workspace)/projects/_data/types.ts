/**
 * 项目空间前端类型定义
 *
 * R-07 重命名：原 mock-projects.ts → types.ts
 *   - MockAgent → ProjectAgent
 *   - MockProject → ProjectListItem
 *   - 删除 MOCK_PROJECTS 数据数组（已被 TanStack Query 真实数据替代，无引用）
 *
 * 三域归属：Hermes Control Kernel（前端展示层类型 — 项目空间卡片/看板/详情视图）
 */

/**
 * 项目空间关联智能体简要信息（用于卡片/看板头像渲染）
 */
export interface ProjectAgent {
  id: string;
  name: string;
  /** 用于渲染智能体头像的 Tailwind bg & text 配色 */
  avatarColor: string;
}

/**
 * 项目空间列表项类型（卡片视图 / 看板视图 / 详情抽屉共用）
 *
 * 字段对齐后端 serializeProject 返回结构（apps/web/src/lib/api-utils.ts），
 * 由 page-client.tsx:adaptProject 负责将后端 project 对象适配为此形态。
 */
export interface ProjectListItem {
  id: string;
  name: string;
  description: string;
  /** 进行中 / 已完成 / 搁置 / 失败（看板列映射；后端枚举 active/completed/on-hold/failed） */
  status: "processing" | "completed" | "on-hold" | "failed";
  agents: ProjectAgent[];
  updatedAt: string;
  /** 行业分类：诊断罗盘行业业态 ID（如 hk-foreign-trade）；null = 暂不指定行业 */
  industryId: string | null;
  /** 项目类型：customer | order | exhibition | product-line（与后端枚举一致） */
  type: string;
  /** 关联客户 */
  relatedClient?: string;
  /** 目标国家/地区（诊断罗盘国家码 cn/hk/us/uk 或自由文本） */
  country?: string;
  /** 产品线 */
  productLine?: string;
  /** 分类标签 */
  tags?: string[];
}
