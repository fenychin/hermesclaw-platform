/**
 * 素材 CDN URL 解析（P2-1 · 真实 CDN 接入点）
 *
 * 写侧（compose / avatar / image-gen / shot / cover）只产出 assetId；
 * 读侧（素材库 / 项目详情）通过本模块把 assetId 解析为可播放/可查看的 CDN URL。
 *
 * 配置即路由：ASSET_CDN_BASE_URL 配置后 URL 即时生效（真实视频渲染集成后，
 * 渲染产物上传 CDN 的约定路径 = `${base}/${assetId}.${ext}`）；未配置返回 null，
 * 前端降级为占位展示（不阻塞浏览）。
 *
 * 环境变量：
 *   ASSET_CDN_BASE_URL —— 例如 https://cdn.example.com/assets
 *   （结尾斜杠容忍；不含协议则默认 https）
 */

export type AssetKind = "video" | "image";

const VIDEO_EXT = ".mp4";
const IMAGE_EXT = ".png";

/** 读取并规范化 CDN base（无配置返回 null）。
 *  防御性清洗：strip 反引号/引号（从 Markdown 文档复制 env 值的常见污染）与首尾空白 */
function cdnBase(): string | null {
  const raw = process.env.ASSET_CDN_BASE_URL?.trim().replace(/[`"']/g, "").trim();
  if (!raw) return null;
  const withProto = /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
  return withProto.replace(/\/+$/, "");
}

/**
 * assetId → CDN URL；未配置 CDN 或 assetId 为空返回 null（前端占位降级）。
 * 视频：`${base}/${assetId}.mp4`；图片：`${base}/${assetId}.png`
 */
export function resolveAssetUrl(assetId: string | null | undefined, kind: AssetKind): string | null {
  const base = cdnBase();
  if (!base || !assetId) return null;
  const ext = kind === "video" ? VIDEO_EXT : IMAGE_EXT;
  return `${base}/${assetId}${ext}`;
}
