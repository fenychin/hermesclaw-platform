/**
 * asset-cdn 单测（P2-1）
 *
 * 覆盖：配置/未配置 CDN、协议补全、结尾斜杠容忍、assetId 空、视频/图片扩展名。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAssetUrl } from "../asset-cdn";

const ENV_KEY = "ASSET_CDN_BASE_URL";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveAssetUrl", () => {
  it("未配置 CDN 返回 null（前端占位降级）", () => {
    vi.stubEnv(ENV_KEY, "");
    expect(resolveAssetUrl("v-abc", "video")).toBeNull();
  });

  it("配置后视频解析为 .mp4", () => {
    vi.stubEnv(ENV_KEY, "https://cdn.example.com/assets");
    expect(resolveAssetUrl("v-abc", "video")).toBe("https://cdn.example.com/assets/v-abc.mp4");
  });

  it("配置后图片解析为 .png", () => {
    vi.stubEnv(ENV_KEY, "https://cdn.example.com/assets");
    expect(resolveAssetUrl("image-xyz", "image")).toBe("https://cdn.example.com/assets/image-xyz.png");
  });

  it("无协议时默认 https", () => {
    vi.stubEnv(ENV_KEY, "cdn.example.com/assets");
    expect(resolveAssetUrl("v-1", "video")).toBe("https://cdn.example.com/assets/v-1.mp4");
  });

  it("结尾多斜杠容忍", () => {
    vi.stubEnv(ENV_KEY, "https://cdn.example.com/assets///");
    expect(resolveAssetUrl("v-1", "video")).toBe("https://cdn.example.com/assets/v-1.mp4");
  });

  it("assetId 为空/undefined 返回 null", () => {
    vi.stubEnv(ENV_KEY, "https://cdn.example.com/assets");
    expect(resolveAssetUrl(null, "video")).toBeNull();
    expect(resolveAssetUrl(undefined, "image")).toBeNull();
    expect(resolveAssetUrl("", "video")).toBeNull();
  });

  it("空白环境变量视为未配置", () => {
    vi.stubEnv(ENV_KEY, "   ");
    expect(resolveAssetUrl("v-1", "video")).toBeNull();
  });

  it("反引号/引号污染清洗（Markdown 文档复制场景）", () => {
    vi.stubEnv(ENV_KEY, "`https://cdn.example.com/assets`");
    expect(resolveAssetUrl("v-1", "video")).toBe("https://cdn.example.com/assets/v-1.mp4");
    vi.stubEnv(ENV_KEY, '"cdn.example.com/assets"');
    expect(resolveAssetUrl("i-1", "image")).toBe("https://cdn.example.com/assets/i-1.png");
    vi.stubEnv(ENV_KEY, "'cdn.example.com'");
    expect(resolveAssetUrl("v-1", "video")).toBe("https://cdn.example.com/v-1.mp4");
  });
});
