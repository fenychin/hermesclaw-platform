/**
 * FactoryConstInfo 完整性测试（阶段 3.3）
 *
 * const_info 是配置下发的单一事实源：默认值必须落在选项集中、
 * 选项值不可重复、locale 必须是合法 BCP-47，防止下发坏配置导致前端白屏。
 */
import { describe, it, expect } from "vitest";
import { FACTORY_CONST_INFO, validateFactoryConstInfo } from "../factory-const-info";

describe("FACTORY_CONST_INFO 内置配置", () => {
  it("通过完整性校验（默认值在选项内 / 无重复 / locale 合法）", () => {
    expect(validateFactoryConstInfo(FACTORY_CONST_INFO)).toEqual([]);
  });

  it("时长档带语义描述（选型引导，不只是数字）", () => {
    for (const tier of FACTORY_CONST_INFO.durationTiers) {
      expect(tier.desc.length).toBeGreaterThan(4);
      expect(tier.label).toContain("s");
    }
    expect(FACTORY_CONST_INFO.durationTiers.length).toBeGreaterThanOrEqual(2);
  });

  it("locale 选项覆盖多市场且默认 zh-CN", () => {
    const values = FACTORY_CONST_INFO.locales.map((l) => l.value);
    expect(values).toContain("zh-CN");
    expect(values).toContain("en-US");
    expect(FACTORY_CONST_INFO.defaults.locale).toBe("zh-CN");
  });

  it("版本号存在（下发缓存与客户端可比对）", () => {
    expect(FACTORY_CONST_INFO.version).toBeGreaterThanOrEqual(2);
  });

  it("v2 架构：视频 5 模型 + 图像 3 模型，互不重叠", () => {
    expect(FACTORY_CONST_INFO.videoModels.length).toBe(5);
    expect(FACTORY_CONST_INFO.imageModels.length).toBe(3);
    const video = FACTORY_CONST_INFO.videoModels.map((m) => m.value);
    const image = FACTORY_CONST_INFO.imageModels.map((m) => m.value);
    expect(video).toEqual(["Seedance 2.5", "Seedance 2.0", "MinMax H3", "Kling V3", "Veo 3.1"]);
    expect(image).toEqual(["GPT Image 2", "Nano Banana 2", "Seedream-5.0-pro"]);
    expect(video.filter((v) => image.includes(v))).toEqual([]);
  });

  it("v3 架构：四 Agent 全 live（P1 三 Agent 管线上线）且有占位引导", () => {
    const viral = FACTORY_CONST_INFO.agents.find((a) => a.id === "viral-replica");
    expect(viral?.status).toBe("live");
    expect(viral?.category).toBe("video");
    for (const a of FACTORY_CONST_INFO.agents) {
      expect(a.status).toBe("live");
      expect(a.placeholder.length).toBeGreaterThan(8);
      expect(a.capabilities.length).toBeGreaterThanOrEqual(3);
    }
    const liveIds = FACTORY_CONST_INFO.agents.map((a) => a.id);
    expect(liveIds).toEqual(
      expect.arrayContaining(["viral-replica", "promo-video", "digital-human", "image-gen"]),
    );
  });

  it("v3 架构：图像张数档含默认值且带语义描述", () => {
    expect(FACTORY_CONST_INFO.imageCountTiers.length).toBeGreaterThanOrEqual(2);
    const values = FACTORY_CONST_INFO.imageCountTiers.map((t) => t.value);
    expect(values).toContain(FACTORY_CONST_INFO.defaults.imageCount);
    for (const tier of FACTORY_CONST_INFO.imageCountTiers) {
      expect(tier.desc.length).toBeGreaterThan(4);
    }
  });
});

describe("validateFactoryConstInfo（坏配置守卫）", () => {
  it("默认值不在选项集中时报错", () => {
    const bad = {
      ...FACTORY_CONST_INFO,
      defaults: { ...FACTORY_CONST_INFO.defaults, model: "不存在的模型" },
    };
    expect(validateFactoryConstInfo(bad)).toContainEqual(expect.stringContaining("videoModels"));
  });

  it("图像模型默认值不在选项集中时报错", () => {
    const bad = {
      ...FACTORY_CONST_INFO,
      defaults: { ...FACTORY_CONST_INFO.defaults, imageModel: "不存在的图像模型" },
    };
    expect(validateFactoryConstInfo(bad)).toContainEqual(expect.stringContaining("imageModels"));
  });

  it("Agent id 重复时报错", () => {
    const bad = {
      ...FACTORY_CONST_INFO,
      agents: [...FACTORY_CONST_INFO.agents, { ...FACTORY_CONST_INFO.agents[0] }],
    };
    expect(validateFactoryConstInfo(bad)).toContainEqual(expect.stringContaining("agents"));
  });

  it("选项值重复时报错", () => {
    const bad = {
      ...FACTORY_CONST_INFO,
      durationTiers: [
        ...FACTORY_CONST_INFO.durationTiers,
        { ...FACTORY_CONST_INFO.durationTiers[0] },
      ],
    };
    expect(validateFactoryConstInfo(bad)).toContainEqual(expect.stringContaining("durationTiers"));
  });

  it("locale 非法 BCP-47 格式时报错", () => {
    const bad = {
      ...FACTORY_CONST_INFO,
      locales: [
        { value: "zh_CN", label: "非法格式" },
        { value: "en-US", label: "English (US)" },
      ],
      defaults: { ...FACTORY_CONST_INFO.defaults, locale: "en-US" },
    };
    expect(validateFactoryConstInfo(bad)).toContainEqual(expect.stringContaining("BCP-47"));
  });
});
