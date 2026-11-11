/**
 * StudioComposer 行为契约（对标 higgsfield 输入栏）：
 *   - 真控件：图像/视频切换、出图模型 popover（官方指导价积分制）、比例 popover、
 *     数量 1-4 popover、产品/头像/品牌 picker、「开始」
 *   - 只读透明展示：视频 tab 的引擎 / 分辨率 / 时长 / 数量 —— 必须是 span，不得渲染成可点选按钮
 *     （「真实可用优先，不做假控件」的回归守卫）
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  EMPTY_BRIEF,
  StudioComposer,
  type GalleryTab,
  type StudioBrief,
} from "@/components/studio/studio-composer";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const PRODUCTS = [{ id: "p1", name: "便携咖啡机", sku: "CF-01" }];
const ASSETS = [{ id: "a1", fileName: "avatar.png", fileType: "image/png", archivedAt: null }];

vi.mock("@/components/content-factory/client", () => ({
  contentFactoryFetch: vi.fn(async (path: string) => {
    if (path.includes("/products")) return PRODUCTS;
    if (path.includes("/assets")) return ASSETS;
    return [];
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

function setup(options: { tab?: GalleryTab; brief?: Partial<StudioBrief> } = {}) {
  const onTabChange = vi.fn();
  const onBriefChange = vi.fn();
  const onStart = vi.fn();
  const initial: StudioBrief = { ...EMPTY_BRIEF, ...(options.brief ?? {}) };

  // 有状态宿主：onBriefChange 真正回写 brief（模拟 factory-home 持有序列），小图条可联动
  function StatefulHost() {
    const [brief, setBrief] = useState<StudioBrief>(initial);
    return (
      <StudioComposer
        tab={options.tab ?? "image"}
        onTabChange={onTabChange}
        brief={brief}
        onBriefChange={(patch) => {
          onBriefChange(patch);
          setBrief((prev) => ({ ...prev, ...patch }));
        }}
        templateCount={8}
        onStart={onStart}
      />
    );
  }

  render(<StatefulHost />);

  return { onTabChange, onBriefChange, onStart };
}

describe("StudioComposer", () => {
  it("图像 tab 渲染输入区、出图模型与数量真控件及 brand CTA", () => {
    setup();

    expect(screen.getByLabelText("创作描述")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("描述一下你想创作什么……")).toBeInTheDocument();

    // 出图模型（真控件 pill，默认模型名）、分辨率（默认 2K）与数量（真控件 pill，默认 1）
    expect(screen.getByRole("button", { name: /GPT Image 2\.5 Sunburst/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /2K/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /数量 1/ })).toBeInTheDocument();
    // 图像 tab 不出现视频专属芯片
    expect(screen.queryByText("时长 · 自动")).not.toBeInTheDocument();
    // 「更多」下拉列表已移除（入口收敛到侧边栏与画廊）
    expect(screen.queryByRole("button", { name: "更多入口" })).not.toBeInTheDocument();

    expect(screen.getByRole("button", { name: /开始/ })).toBeInTheDocument();
    expect(screen.getByText("8 个模板")).toBeInTheDocument();
  });

  it("视频 tab 切换到视频文案、视频模型真控件与只读芯片", () => {
    setup({ tab: "video" });

    expect(screen.getByPlaceholderText("请描述一下你想制作的视频……")).toBeInTheDocument();
    // 视频模型真控件（默认 Seedance 2.5）
    expect(screen.getByRole("button", { name: /Seedance 2\.5/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /2K/ })).toBeInTheDocument();
    expect(screen.getByText("1/4")).toBeInTheDocument(); // 数量步进器
    expect(screen.getByRole("button", { name: /5s/ })).toBeInTheDocument(); // 时长
  });

  it("视频模型 popover 列出视频目录（含官方指导价积分）并回写 videoModelId", async () => {
    const { onBriefChange } = setup({ tab: "video" });

    await userEvent.click(screen.getByRole("button", { name: /Seedance 2\.5/ }));
    // 24bd9ca2 起定价从积分制改为人民币结算价（单价=USD 指导价×汇率×损耗，跨环境非确定值，断言格式不锚数值）
    expect(await screen.findByText(/视频模型 · 人民币结算价/)).toBeInTheDocument();
    expect(screen.getAllByText(/\/条/).length).toBeGreaterThan(0); // 各模型行 ¥x.xx/条 · 5 秒档

    const miniRow = screen.getByText("MiniMax H3", { exact: true }).closest("button");
    if (!miniRow) throw new Error("MiniMax H3 行不存在");
    await userEvent.click(miniRow);
    expect(onBriefChange).toHaveBeenCalledWith({ videoModelId: "minimax-h3" });
  });

  it("点击图像 / 视频触发 onTabChange", async () => {
    const { onTabChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: "视频" }));
    expect(onTabChange).toHaveBeenCalledWith("video");
  });

  it("「开始」触发 onStart", async () => {
    const { onStart } = setup();

    await userEvent.click(screen.getByRole("button", { name: /开始/ }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("视频 tab 只读芯片不得渲染为可点选控件（不做假控件守卫）", () => {
    setup({ tab: "video" });

    expect(screen.queryByText("数量 · 自动")).not.toBeInTheDocument();
    expect(screen.queryByText("时长 · 自动")).not.toBeInTheDocument();
    expect(screen.queryByText("分辨率 · 自动")).not.toBeInTheDocument();
    // 视频 tab 不出现图像 tab 的模型 / 数量真控件
    expect(screen.queryByRole("button", { name: /GPT Image/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /数量 1/ })).not.toBeInTheDocument();
  });

  it("模型 popover 列出模型目录（含官方指导价积分）并回写 modelId", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: /GPT Image 2\.5 Sunburst/ }));
    // 24bd9ca2 起定价从积分制改为人民币结算价（断言格式不锚数值，理由同视频目录用例）
    expect(await screen.findByText(/出图模型 · 人民币结算价/)).toBeInTheDocument();
    expect(screen.getAllByText(/\/张/).length).toBeGreaterThan(0); // 各模型行 ¥x.xx/张

    await userEvent.click(screen.getByRole("button", { name: /Nano Banana Pro/ }));
    expect(onBriefChange).toHaveBeenCalledWith({ modelId: "nano-banana-pro" });
  });

  it("数量 popover 列出 1-4 档并回写 imageCount", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: /数量 1/ }));
    expect(await screen.findByText("每镜头出图数量")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /3 张/ }));
    expect(onBriefChange).toHaveBeenCalledWith({ imageCount: 3 });
  });

  it("比例 popover 列出画幅比例并回写 aspectRatio", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: /9:16/ }));
    expect(await screen.findByText("画幅比例")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /1:1/ }));
    expect(onBriefChange).toHaveBeenCalledWith({ aspectRatio: "1:1" });
  });

  it("{+} 面板产品列表选择并回写 productId / productName", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: "添加素材来源" }));
    expect(await screen.findByText("上传媒体")).toBeInTheDocument();

    // 面板内切到「产品」数据列表
    await userEvent.click(screen.getByRole("button", { name: "产品" }));
    expect(await screen.findByText(/便携咖啡机/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /便携咖啡机/ }));
    expect(onBriefChange).toHaveBeenCalledWith({ productId: "p1", productName: "便携咖啡机" });
  });

  it("{+} 面板头像列表选择并回写 avatarAssetId / avatarAssetName", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: "添加素材来源" }));
    expect(await screen.findByText("上传媒体")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "头像" }));
    // MediaSquareCard 重构后：全卡按钮 = 预览（title 含文件名），选用按钮 = hover 层「设为出镜头像」
    await userEvent.click(await screen.findByRole("button", { name: "设为出镜头像" }));
    expect(onBriefChange).toHaveBeenCalledWith({ avatarAssetId: "a1", avatarAssetName: "avatar.png" });
  });

  it("视频数量步进器加减并回写 imageCount", async () => {
    const { onBriefChange } = setup({ tab: "video" });

    await userEvent.click(screen.getByRole("button", { name: "增加数量" }));
    expect(onBriefChange).toHaveBeenCalledWith({ imageCount: 2 });
    await userEvent.click(screen.getByRole("button", { name: "减少数量" }));
    expect(onBriefChange).toHaveBeenCalledWith({ imageCount: 1 });
  });

  it("视频时长滑杆拖动回写 durationSec", async () => {
    const { onBriefChange } = setup({ tab: "video" });

    await userEvent.click(screen.getByRole("button", { name: /5s/ }));
    expect(await screen.findByText("单条成片时长")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider", { name: "时长滑杆" }), {
      target: { value: "30" },
    });
    expect(onBriefChange).toHaveBeenCalledWith({ durationSec: 30 });
  });

  it("分辨率 popover 列出 1K/2K/4K 并回写 resolution", async () => {
    const { onBriefChange } = setup();

    await userEvent.click(screen.getByRole("button", { name: /2K/ }));
    expect(await screen.findByText("分辨率质量")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /4K/ }));
    expect(onBriefChange).toHaveBeenCalledWith({ resolution: "4K" });
  });

  it("已选参考以小图条显示在输入框最前（依添加顺序、只显示图不显示文件名）", async () => {
    const { onBriefChange } = setup();

    // 面板选产品
    await userEvent.click(screen.getByRole("button", { name: "添加素材来源" }));
    await screen.findByText("上传媒体");
    await userEvent.click(screen.getByRole("button", { name: "产品" }));
    await userEvent.click(await screen.findByRole("button", { name: /便携咖啡机/ }));
    // 面板选头像
    await userEvent.click(screen.getByRole("button", { name: "添加素材来源" }));
    await userEvent.click(screen.getByRole("button", { name: "头像" }));
    // MediaSquareCard 重构后选用走 hover 层「设为出镜头像」按钮（全卡按钮是预览）
    await userEvent.click(await screen.findByRole("button", { name: "设为出镜头像" }));

    // 小图条在输入框最前（textarea 之前），按添加顺序：产品在前、头像在后
    const productThumb = screen.getByTitle("推广产品");
    const avatarThumb = screen.getByTitle("出镜头像");
    expect(productThumb).toBeInTheDocument();
    expect(avatarThumb.querySelector("img")).not.toBeNull();
    expect(
      productThumb.compareDocumentPosition(avatarThumb) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // textarea 在小图条之后
    const textarea = screen.getByLabelText("创作描述");
    expect(productThumb.compareDocumentPosition(textarea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 只显示图不显示文件名
    expect(screen.queryByText("便携咖啡机")).not.toBeInTheDocument();
    expect(screen.queryByText("avatar.png")).not.toBeInTheDocument();
    // 清除：悬停 × 按钮
    expect(screen.getByRole("button", { name: "移除推广产品" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "移除出镜头像" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "移除推广产品" }));
    expect(onBriefChange).toHaveBeenCalledWith({ productId: null, productName: null });
  });
});
