// @vitest-environment node
// 交付型意图（PPT/HTML）自动路由 GLM —— 纯函数单测（2026-11-03）
// 2026-11-03 回滚：glm-5.3-flash 真实验证两轮 10 页 deck 均失败（截断/被判定为 report），
// 交付路由回滚到 glm-5.3 标准版。
import { describe, it, expect, vi, afterEach } from "vitest";
import { withDeliverableGlmRoute } from "../model-router";

const baseRoute = { provider: "deepseek" as const, model: "deepseek-chat", reason: "默认路由" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("withDeliverableGlmRoute", () => {
  it("交付意图 + zai 已配置：覆盖为 GLM-5.3 标准版（flash 一次性成稿能力不足，已回滚）", () => {
    vi.stubEnv("ZHIPU_API_KEY", "test-key");
    const r = withDeliverableGlmRoute(baseRoute, true);
    expect(r.provider).toBe("zai");
    expect(r.model).toBe("glm-5.3");
    expect(r.model).not.toBe("glm-5.3-flash");
    expect(r.reason).toContain("交付任务自动路由 GLM");
  });

  it("交付意图但 zai 未配置：保留原路由（下游救捞兜底）", () => {
    vi.stubEnv("ZHIPU_API_KEY", "");
    const r = withDeliverableGlmRoute(baseRoute, true);
    expect(r.provider).toBe("deepseek");
    expect(r.model).toBe("deepseek-chat");
  });

  it("非交付意图：不覆盖", () => {
    vi.stubEnv("ZHIPU_API_KEY", "test-key");
    const r = withDeliverableGlmRoute(baseRoute, false);
    expect(r).toEqual(baseRoute);
  });

  it("已是 GLM-5.3 标准版：幂等返回（glm-5.3-flash 则覆盖为标准版）", () => {
    vi.stubEnv("ZHIPU_API_KEY", "test-key");
    const stdRoute = { provider: "zai" as const, model: "glm-5.3", reason: "已是标准版" };
    expect(withDeliverableGlmRoute(stdRoute, true)).toEqual(stdRoute);
    const flashRoute = { provider: "zai" as const, model: "glm-5.3-flash", reason: "Flash" };
    expect(withDeliverableGlmRoute(flashRoute, true).model).toBe("glm-5.3");
  });
});
