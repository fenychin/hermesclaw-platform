/**
 * 营销工作室 · 风格目录分组（共享常量）
 *
 * 数据源：marketing-reference 参考素材库（/marketing-reference/manifest.json（由包 assets 经通用静态路由提供） 的
 * group="styles" 条目，由 industry-packs/marketing-reference/scripts/sync-reference-assets.mjs 产出）。
 * 按「图片 / 视频」两个媒介分组，组内再分风格类目（与参考素材库类目一一对应）。
 */

export interface StyleGroupDef {
  /** 类目（对应 manifest items.category） */
  category: string;
  /** 侧边栏显示名 */
  label: string;
}

export interface StyleMediumGroup {
  medium: "图片" | "视频";
  groups: StyleGroupDef[];
}

export const STYLE_MEDIUM_GROUPS: StyleMediumGroup[] = [
  {
    medium: "图片",
    groups: [
      { category: "Product shot", label: "产品镜头" },
      { category: "Ad", label: "广告" },
      { category: "Marketplace", label: "市场" },
      { category: "Poster", label: "海报" },
    ],
  },
  {
    medium: "视频",
    groups: [
      { category: "UGC video", label: "UGC" },
      { category: "Product motion", label: "运动" },
    ],
  },
];
