/** 站点级常量配置 */
import { BRAND } from "@/lib/branding";

export const siteConfig = {
  /** 品牌名 */
  name: BRAND.product,
  /** 版本标识 */
  version: "v2",
  /** 一句话定位（PRD 17） */
  tagline: BRAND.positioning,
  /** 定位语 */
  positioning: BRAND.tagline,
  /** 根路由默认落地页（PRD：新话题为超级入口） */
  defaultRoute: "/workspace/chat",
} as const;
