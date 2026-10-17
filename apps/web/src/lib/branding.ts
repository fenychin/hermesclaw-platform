/**
 * ORRIX 品牌常量集中出口（Brand Configuration Layer）
 *
 * 仅用于 UI Projection / Public Documentation / Metadata 层。
 * 所有用户可见品牌文案应从此模块读取，避免散落硬编码。
 *
 * 三域归属：Brand Configuration（非控制内核 / 非执行层 / 非行业插件层）
 *
 * 注意：本模块只承载「对外品牌文案」。源码内部 legacy technical
 * identifiers（Hermes / OpenClaw / hermes-kernel / openclaw-adapter /
 * /api/hermes/* / /api/openclaw/* / HERMES_* / OPENCLAW_* 等）保留不变，
 * 不在本模块映射，以维持运行时 / 数据库 / API / 事件兼容。
 */
export const BRAND = {
  /** 对外产品名 */
  product: "ORRIX",
  /** 控制内核对外名（internal legacy identifier: Hermes） */
  controlPlane: "ORRIX Core",
  /** 执行运行时对外名（internal legacy identifier: OpenClaw） */
  executionPlane: "ORRIX Edge",
  /** 行业插件层对外名 */
  industryLayer: "ORRIX Pack",
  /** 定位语（中英双语） */
  tagline: "Every AI Action, Accounted For. 每一次AI行动，皆可追溯。",
  /** 短定位语（用于 metadata description 等空间受限场景） */
  taglineShort: "每一次AI行动，皆可追溯",
  /** 一句话产品定位 */
  positioning: "面向中小企业的 AI 数字员工基础平台",
  /** 版权署名 */
  copyright: "ORRIX",
  /** 内测版本标识（仅 UI 展示，与 package.json / migration 无关） */
  displayVersion: "V3.00.24.00-Beta",
} as const;

export type Brand = typeof BRAND;

/**
 * executionDomain → 对外域标签映射（UI Projection 专用）
 *
 * 键为后端契约中的内部 legacy 值（hermes / openclaw），
 * 仅用于显示层投影，后端契约值不得改动。
 */
export const DOMAIN_LABEL: Record<string, string> = {
  hermes: BRAND.controlPlane,
  openclaw: BRAND.executionPlane,
};

/**
 * capabilityKey → 对外能力标签映射（UI Projection 专用）
 *
 * 未命中的键由调用方回退显示原始 capabilityKey。
 */
export const CAPABILITY_LABEL: Record<string, string> = {
  "default-hermes": "ORRIX Core 默认能力",
};
