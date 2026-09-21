// @vitest-environment node
/**
 * 营销工作室 run 输入契约（三模式判别联合）单测 —— 批次二（图3/图4）回归
 *
 * 覆盖：
 * - mode="template"（图5，批次一）：templateId / productId 必需，aspectRatio 白名单
 * - mode="viral"（图3，批次二）：productId + viralAd.summary 必需，title/transcript 可选，长度上限
 * - mode="product_link"（图4，批次二）：productUrl 必需且须为合法 URL
 * - studioRunCreateSchema 判别联合：按 mode 严格分派，未知/缺失 mode 拒绝
 *
 * 仅测 Zod 契约层：prisma 与编排服务全 mock，保持用例封闭（不触库）。
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/server/content-factory/audit", () => ({
  recordContentFactoryAudit: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/campaign-service", () => ({
  createCampaign: vi.fn(),
  transitionCampaign: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/strategy-service", () => ({
  generateBriefs: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/brief-approval-service", () => ({
  decideBriefViaApproval: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/product-service", () => ({
  createProduct: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/script-factory-service", () => ({
  decideShot: vi.fn(),
  generateScript: vi.fn(),
  updateStoryboard: vi.fn(),
  decideScriptViaApproval: vi.fn(),
  assertScriptGeneratable: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/generation-orchestrator", () => ({
  enqueueGenerationJob: vi.fn(),
}));
vi.mock("@/lib/server/content-factory/script-contract", () => ({
  normalizeStoryboardRows: vi.fn(() => []),
}));

import {
  studioTemplateRunInputSchema,
  studioViralRunInputSchema,
  studioProductLinkRunInputSchema,
  studioRunCreateSchema,
} from "@/lib/server/content-factory/studio-run-service";

describe("studioTemplateRunInputSchema（图5 · 批次一）", () => {
  const valid = { mode: "template", templateId: "tpl-1", productId: "p-1" };

  it("最小合法输入通过（templateId + productId 必需）", () => {
    const result = studioTemplateRunInputSchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it("缺 templateId 或 productId 拒绝", () => {
    expect(
      studioTemplateRunInputSchema.safeParse({ mode: "template", templateId: "tpl-1" }).success,
    ).toBe(false);
    expect(
      studioTemplateRunInputSchema.safeParse({ mode: "template", productId: "p-1" }).success,
    ).toBe(false);
  });

  it("aspectRatio 仅接受白名单比例", () => {
    expect(
      studioTemplateRunInputSchema.safeParse({ ...valid, aspectRatio: "21:9" }).success,
    ).toBe(false);
    expect(
      studioTemplateRunInputSchema.safeParse({ ...valid, aspectRatio: "9:16" }).success,
    ).toBe(true);
  });
});

describe("studioViralRunInputSchema（图3 · 批次二）", () => {
  const valid = {
    mode: "viral",
    productId: "p-1",
    viralAd: { summary: "爆款广告文案：同样的噱头，同样的能量" },
  };

  it("最小合法输入通过：仅 productId + viralAd.summary", () => {
    const result = studioViralRunInputSchema.safeParse(valid);
    expect(result.success).toBe(true);
  });

  it("title 与 transcript 可选透传", () => {
    const result = studioViralRunInputSchema.safeParse({
      ...valid,
      viralAd: {
        title: "爆款标题",
        summary: valid.viralAd.summary,
        transcript: "逐字稿内容",
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.mode).toBe("viral");
      expect(result.data.viralAd.title).toBe("爆款标题");
      expect(result.data.viralAd.transcript).toBe("逐字稿内容");
    }
  });

  it("缺 summary / 空 summary / 纯空白 summary 拒绝", () => {
    expect(
      studioViralRunInputSchema.safeParse({ mode: "viral", productId: "p-1", viralAd: {} }).success,
    ).toBe(false);
    expect(
      studioViralRunInputSchema.safeParse({
        mode: "viral",
        productId: "p-1",
        viralAd: { summary: "" },
      }).success,
    ).toBe(false);
    expect(
      studioViralRunInputSchema.safeParse({
        mode: "viral",
        productId: "p-1",
        viralAd: { summary: "   " },
      }).success,
    ).toBe(false);
  });

  it("summary > 2000 / transcript > 5000 / description > 500 拒绝", () => {
    expect(
      studioViralRunInputSchema.safeParse({
        ...valid,
        viralAd: { summary: "x".repeat(2001) },
      }).success,
    ).toBe(false);
    expect(
      studioViralRunInputSchema.safeParse({
        ...valid,
        viralAd: { summary: valid.viralAd.summary, transcript: "x".repeat(5001) },
      }).success,
    ).toBe(false);
    expect(
      studioViralRunInputSchema.safeParse({ ...valid, description: "x".repeat(501) }).success,
    ).toBe(false);
  });

  it("缺 productId 拒绝", () => {
    expect(
      studioViralRunInputSchema.safeParse({ mode: "viral", viralAd: { summary: "s" } }).success,
    ).toBe(false);
  });
});

describe("studioProductLinkRunInputSchema（图4 · 批次二）", () => {
  it("合法 https 链接通过", () => {
    const result = studioProductLinkRunInputSchema.safeParse({
      mode: "product_link",
      productUrl: "https://store.example.com/products/aurora-lamp",
    });
    expect(result.success).toBe(true);
  });

  it("缺 productUrl / 非法 URL / 超长 URL 拒绝", () => {
    expect(studioProductLinkRunInputSchema.safeParse({ mode: "product_link" }).success).toBe(
      false,
    );
    expect(
      studioProductLinkRunInputSchema.safeParse({
        mode: "product_link",
        productUrl: "not-a-url",
      }).success,
    ).toBe(false);
    expect(
      studioProductLinkRunInputSchema.safeParse({
        mode: "product_link",
        productUrl: `https://e.com/${"x".repeat(2100)}`,
      }).success,
    ).toBe(false);
  });

  it("description 可选（≤500）", () => {
    expect(
      studioProductLinkRunInputSchema.safeParse({
        mode: "product_link",
        productUrl: "https://e.com/p",
        description: "补充卖点",
      }).success,
    ).toBe(true);
    expect(
      studioProductLinkRunInputSchema.safeParse({
        mode: "product_link",
        productUrl: "https://e.com/p",
        description: "x".repeat(501),
      }).success,
    ).toBe(false);
  });
});

describe("studioRunCreateSchema（三模式判别联合）", () => {
  it("三种 mode 各自通过对应分支", () => {
    expect(
      studioRunCreateSchema.safeParse({ mode: "template", templateId: "t", productId: "p" })
        .success,
    ).toBe(true);
    expect(
      studioRunCreateSchema.safeParse({
        mode: "viral",
        productId: "p",
        viralAd: { summary: "s" },
      }).success,
    ).toBe(true);
    expect(
      studioRunCreateSchema.safeParse({ mode: "product_link", productUrl: "https://e.com/p" })
        .success,
    ).toBe(true);
  });

  it("未知 mode 与缺失 mode 拒绝", () => {
    expect(studioRunCreateSchema.safeParse({ mode: "unknown" }).success).toBe(false);
    expect(studioRunCreateSchema.safeParse({ templateId: "t", productId: "p" }).success).toBe(
      false,
    );
  });

  it("viral 输入按 mode 严格分派（不会误入 template 分支）", () => {
    const result = studioRunCreateSchema.safeParse({
      mode: "viral",
      productId: "p",
      viralAd: { summary: "s" },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.mode).toBe("viral");
    }
  });
});
