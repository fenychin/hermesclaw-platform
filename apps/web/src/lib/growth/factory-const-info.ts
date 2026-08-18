/**
 * 内容工厂 const_info 配置（v3 · P1 三 Agent 管线上线）
 *
 * v3 变更（促销视频 / 数字人视频 / 图像生成 转 live）：
 * - 四 Agent 全 live：爆款复刻 / 促销视频 / 数字人视频（视频类）
 *   + 图像生成（图像类，批量出图 + 选图入素材库）
 * - 新增 imageCountTiers：图像生成候选张数档（成本随张数联动熔断）
 *
 * v2 变更（对话模式 = 创作工作台总入口）：
 * - models 拆分为 videoModels / imageModels（按创作类别过滤下发）
 * - 新增 agents 注册表；模型清单对齐：视频 5 款 + 图像 3 款
 *
 * 下发方式：GET /api/growth/factory/config（单一事实源，未来可按行业包定制）；
 * 客户端打包内嵌同一份作为离线兜底（接口不可用时不白屏）。
 */

export interface FactoryOption<T extends string | number = string> {
  value: T;
  label: string;
  desc?: string;
}

export interface FactoryDurationTier {
  value: number;
  label: string;
  desc: string;
}

/** 创作类别：视频生成 / 图像生成 */
export type FactoryCategory = "video" | "image";

/** Agent 生命周期 */
export type FactoryAgentStatus = "live" | "planned";

/** Agent 注册表条目（工作台 Agent chips 数据源） */
export interface FactoryAgentMeta {
  id: "viral-replica" | "promo-video" | "digital-human" | "image-gen";
  category: FactoryCategory;
  name: string;
  desc: string;
  status: FactoryAgentStatus;
  /** 该 Agent 下输入框占位示例（对话即交付：占位即引导） */
  placeholder: string;
  /** 能力标签（chips 副标题 / 规划说明） */
  capabilities: string[];
}

export interface FactoryConstInfo {
  version: number;
  /** Agent 注册表（工作台 chips） */
  agents: FactoryAgentMeta[];
  /** 视频生成模型 */
  videoModels: FactoryOption[];
  /** 图像生成模型 */
  imageModels: FactoryOption[];
  /** 时长档：档位 + 语义描述（选型引导，不只是数字）；仅视频类别适用 */
  durationTiers: FactoryDurationTier[];
  /** 图像生成候选张数档（成本随张数联动熔断）；仅图像类别适用 */
  imageCountTiers: FactoryDurationTier[];
  /** 分辨率 */
  resolutions: FactoryOption[];
  /** 尺寸比例 */
  aspectRatios: FactoryOption[];
  /** 内容风格 */
  styles: FactoryOption[];
  /** 目标市场/配音语言（locale 下发） */
  locales: FactoryOption[];
  /** 各配置项默认值（新会话初值） */
  defaults: {
    model: string;
    imageModel: string;
    duration: number;
    imageCount: number;
    resolution: string;
    aspectRatio: string;
    style: string;
    locale: string;
  };
}

export const FACTORY_CONST_INFO: FactoryConstInfo = {
  version: 3,

  agents: [
    {
      id: "viral-replica",
      category: "video",
      name: "爆款复刻",
      desc: "反拆爆款结构 · 12 阶段合规链路",
      status: "live",
      placeholder:
        "输入文字或 @ 参考内容，自由组合图、文、音、视频多元元素。例如：@图片1中的人物手持 @图片2的商品模仿 @视频1的动作，音色参考 @音频1",
      capabilities: ["结构反拆", "三决策审批", "成本熔断", "原创性检查"],
    },
    {
      id: "promo-video",
      category: "video",
      name: "促销视频",
      desc: "电商商品链接 → 卖点 → 促销成片",
      status: "live",
      placeholder: "粘贴电商商品页链接（Amazon / Shopify / TikTok Shop…），自动提取卖点与促销信息，生成转化促销视频",
      capabilities: ["商品链接解析", "卖点证据提取", "促销脚本"],
    },
    {
      id: "digital-human",
      category: "video",
      name: "数字人视频",
      desc: "TikTok 原生感 AI 数字人口播",
      status: "live",
      placeholder: "输入口播要点（或完整口播稿），选择数字人形象，生成 TikTok 原生感数字人口播视频",
      capabilities: ["数字人形象", "口型 TTS", "TikTok 原生感"],
    },
    {
      id: "image-gen",
      category: "image",
      name: "图像生成",
      desc: "文生图 · 图生图 → 入素材库",
      status: "live",
      placeholder: "描述想要的画面，例如：极简风格的产品主图，白底，柔和阴影，适合电商详情页首屏",
      capabilities: ["文生图", "图生图", "批量出图", "入素材库"],
    },
  ],

  videoModels: [
    { value: "Seedance 2.5", label: "Seedance 2.5", desc: "旗舰档，动作一致性最佳" },
    { value: "Seedance 2.0", label: "Seedance 2.0", desc: "均衡档，速度快成本低" },
    { value: "MinMax H3", label: "MinMax H3", desc: "新锐档，指令跟随强" },
    { value: "Kling V3", label: "Kling V3", desc: "国产强项，中文口型适配好" },
    { value: "Veo 3.1", label: "Veo 3.1", desc: "顶级画质，原生音效" },
  ],

  imageModels: [
    { value: "GPT Image 2", label: "GPT Image 2", desc: "指令理解最佳，文字渲染强" },
    { value: "Nano Banana 2", label: "Nano Banana 2", desc: "快出低成本，适合批量试款" },
    { value: "Seedream-5.0-pro", label: "Seedream-5.0-pro", desc: "国产旗舰，中文海报友好" },
  ],

  durationTiers: [
    { value: 15, label: "15s", desc: "快节奏种草 · 完播率优先" },
    { value: 30, label: "30s", desc: "深度讲解 · 转化率优先" },
  ],

  imageCountTiers: [
    { value: 2, label: "2 张", desc: "低成本试款" },
    { value: 4, label: "4 张", desc: "标准候选对比" },
    { value: 6, label: "6 张", desc: "多方案比稿" },
    { value: 8, label: "8 张", desc: "批量铺量（成本上限内）" },
  ],

  resolutions: [
    { value: "480p", label: "480p", desc: "试款草稿" },
    { value: "720p", label: "720p", desc: "分发标准" },
    { value: "1080p", label: "1080p", desc: "高清精修" },
  ],

  aspectRatios: [
    { value: "9:16", label: "9:16", desc: "竖版 · Shorts/Reels/TikTok" },
    { value: "16:9", label: "16:9", desc: "横版 · YouTube" },
    { value: "1:1", label: "1:1", desc: "方版 · 信息流" },
  ],

  styles: [
    { value: "反常识钩子", label: "反常识钩子", desc: "前 3 秒颠覆认知，留人优先" },
    { value: "快节奏", label: "快节奏", desc: "高频剪辑，信息密度拉满" },
    { value: "专业口播", label: "专业口播", desc: "权威人设，信任转化" },
    { value: "情感叙事", label: "情感叙事", desc: "故事带入，共鸣涨粉" },
  ],

  locales: [
    { value: "zh-CN", label: "中文（简体）", desc: "国内市场 / 中文配音" },
    { value: "en-US", label: "English (US)", desc: "北美市场 / 英文配音" },
    { value: "ja-JP", label: "日本語", desc: "日本市场 / 日文配音" },
    { value: "de-DE", label: "Deutsch", desc: "德国市场 / 德文配音" },
  ],

  defaults: {
    model: "Seedance 2.5",
    imageModel: "Seedream-5.0-pro",
    duration: 15,
    imageCount: 4,
    resolution: "720p",
    aspectRatio: "9:16",
    style: "反常识钩子",
    locale: "zh-CN",
  },
};

/** 按创作类别取模型清单 */
export function modelsForCategory(info: FactoryConstInfo, category: FactoryCategory): FactoryOption[] {
  return category === "video" ? info.videoModels : info.imageModels;
}

/** 校验 const_info 完整性（单测用）：默认值必须存在于对应选项集，选项值不可重复 */
export function validateFactoryConstInfo(info: FactoryConstInfo): string[] {
  const problems: string[] = [];
  const check = <T>(key: string, options: Array<{ value: T }>, def: T) => {
    const values = options.map((o) => o.value);
    if (new Set(values).size !== values.length) problems.push(`${key} 存在重复选项值`);
    if (!values.includes(def)) problems.push(`${key} 默认值 ${String(def)} 不在选项中`);
  };
  check("videoModels", info.videoModels, info.defaults.model);
  check("imageModels", info.imageModels, info.defaults.imageModel);
  check("resolutions", info.resolutions, info.defaults.resolution);
  check("aspectRatios", info.aspectRatios, info.defaults.aspectRatio);
  check("styles", info.styles, info.defaults.style);
  check("locales", info.locales, info.defaults.locale);
  const durations = info.durationTiers.map((d) => d.value);
  if (new Set(durations).size !== durations.length) problems.push("durationTiers 存在重复选项值");
  if (!durations.includes(info.defaults.duration)) problems.push(`durationTiers 默认值 ${info.defaults.duration} 不在选项中`);
  const counts = info.imageCountTiers.map((d) => d.value);
  if (new Set(counts).size !== counts.length) problems.push("imageCountTiers 存在重复选项值");
  if (!counts.includes(info.defaults.imageCount)) problems.push(`imageCountTiers 默认值 ${info.defaults.imageCount} 不在选项中`);
  if (!info.locales.every((l) => /^[a-z]{2}-[A-Z]{2}$/.test(l.value))) problems.push("locales 存在非法 BCP-47 值");
  // agents：live Agent 至少 1 个且 id 唯一；live 视频链路依赖爆款复刻
  const agentIds = info.agents.map((a) => a.id);
  if (new Set(agentIds).size !== agentIds.length) problems.push("agents 存在重复 id");
  if (!info.agents.some((a) => a.status === "live")) problems.push("agents 至少需要 1 个 live Agent");
  if (info.agents.some((a) => a.status === "live" && !a.placeholder)) problems.push("live Agent 必须提供 placeholder");
  return problems;
}
