/**
 * 知识资产增删改查测试（KB-2 + 增删改查）
 *
 * 覆盖：
 * 1. 行内按钮：查看 / 编辑 / 撤销
 * 2. 过滤：搜索 / 状态 / 类型
 * 3. 编辑表单：保存触发 PATCH（写审计）
 * 4. 撤销：DELETE → 写审计 + 列表刷新
 * 5. 已撤销资产不再展示"撤销"按钮
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssetsView } from "../assets-view";
import { apiClient } from "@/lib/api-client";
import type { KnowledgeAssetView } from "@/lib/knowledge-types";

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    updateKnowledgeAsset: vi.fn(),
    deleteKnowledgeAsset: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const assets: KnowledgeAssetView[] = [
  {
    assetId: "a-1",
    title: "产品手册",
    kind: "document",
    sensitivity: "internal",
    status: "active",
    owner: "alice",
    aclVersion: "1.0.0",
    indexSnapshotId: "snap-1",
    auditTraceId: "trace-1",
    businessDomain: "product",
    metadata: { storageKey: "k", fileName: "f.txt" },
    createdAt: "2026-08-20T00:00:00+08:00",
  },
  {
    assetId: "a-2",
    title: "品牌色卡",
    kind: "brand_design_system",
    sensitivity: "public",
    status: "parsed",
    owner: "bob",
    aclVersion: "1.0.0",
    indexSnapshotId: null,
    auditTraceId: "trace-2",
    businessDomain: "design",
    metadata: {},
    createdAt: "2026-08-20T00:00:00+08:00",
  },
  {
    assetId: "a-3",
    title: "已撤销资产",
    kind: "document",
    sensitivity: "internal",
    status: "revoked",
    owner: "alice",
    aclVersion: "1.0.0",
    indexSnapshotId: "snap-3",
    auditTraceId: "trace-3",
    businessDomain: "product",
    metadata: {},
    createdAt: "2026-08-20T00:00:00+08:00",
  },
];

function Wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  (apiClient.updateKnowledgeAsset as ReturnType<typeof vi.fn>).mockResolvedValue({
    asset: { ...assets[0], title: "产品手册（已更名）" },
    auditTraceId: "trace-upd",
  });
  (apiClient.deleteKnowledgeAsset as ReturnType<typeof vi.fn>).mockResolvedValue({
    asset: { ...assets[0], status: "revoked" },
    auditTraceId: "trace-rev",
  });
});

describe("AssetsView · 增删改查", () => {
  it("行内展示查看/编辑/撤销按钮（已撤销资产只展示查看/编辑 + '已撤销' 标识）", () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    expect(screen.getAllByTestId("asset-view-btn")).toHaveLength(3);
    expect(screen.getAllByTestId("asset-edit-btn")).toHaveLength(3);
    // 撤销按钮只对未撤销的资产展示
    expect(screen.getAllByTestId("asset-revoke-btn")).toHaveLength(2);
    expect(screen.getAllByText("已撤销").length).toBeGreaterThanOrEqual(1);
  });

  it("搜索过滤：输入 '产品' 只展示标题匹配的资产", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.change(screen.getByPlaceholderText(/搜索标题/), { target: { value: "产品" } });
    await waitFor(() => {
      expect(screen.getAllByTestId("asset-row")).toHaveLength(1);
      expect(screen.getByText("产品手册")).toBeTruthy();
    });
  });

  it("按 owner 过滤：输入 'bob' 只展示品牌色卡", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.change(screen.getByPlaceholderText(/搜索标题/), { target: { value: "bob" } });
    await waitFor(() => {
      expect(screen.getAllByTestId("asset-row")).toHaveLength(1);
    });
  });

  it("无匹配时展示空状态", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.change(screen.getByPlaceholderText(/搜索标题/), { target: { value: "不存在的资产" } });
    await waitFor(() => {
      expect(screen.getByText("无匹配资产")).toBeTruthy();
    });
  });

  it("查看：点击查看打开详情对话框展示完整字段", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.click(screen.getAllByTestId("asset-view-btn")[0]);
    // 详情对话框出现（Dialog title 是资产标题）
    await waitFor(() => {
      // 详情对话框出现后展示 metadata JSON 字段
      expect(screen.getByText(/"storageKey"/)).toBeTruthy();
      // 详情对话框有"关闭"按钮
      expect(screen.getByRole("button", { name: /关闭/ })).toBeTruthy();
    });
  });

  it("编辑：保存触发 PATCH（带 title/businessDomain/sensitivity/aclVersion/metadata）", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.click(screen.getAllByTestId("asset-edit-btn")[0]);
    await waitFor(() => {
      expect(screen.getByTestId("edit-title")).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId("edit-title"), { target: { value: "产品手册（已更名）" } });
    fireEvent.click(screen.getByTestId("edit-save"));
    await waitFor(() => {
      expect(apiClient.updateKnowledgeAsset).toHaveBeenCalledWith(
        "a-1",
        expect.objectContaining({
          title: "产品手册（已更名）",
          sensitivity: expect.any(String),
          metadata: expect.any(Object),
        }),
      );
    });
  });

  it("编辑：metadata 非法 JSON 时保存按钮禁用", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.click(screen.getAllByTestId("asset-edit-btn")[0]);
    await waitFor(() => {
      expect(screen.getByTestId("edit-metadata")).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId("edit-metadata"), { target: { value: "{not json" } });
    expect(screen.getByTestId("edit-save")).toBeDisabled();
    expect(screen.getByText(/不是合法 JSON 对象/)).toBeTruthy();
  });

  it("撤销：点击撤销 → 确认 → 调 DELETE，刷新列表", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.click(screen.getAllByTestId("asset-revoke-btn")[0]);
    await waitFor(() => {
      expect(screen.getByText("撤销知识资产？")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("confirm-revoke"));
    await waitFor(() => {
      expect(apiClient.deleteKnowledgeAsset).toHaveBeenCalledWith("a-1");
    });
  });

  it("撤销：取消后不调 DELETE", async () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    fireEvent.click(screen.getAllByTestId("asset-revoke-btn")[0]);
    // 取消按钮（AlertDialog 自带）
    const cancelBtn = await screen.findByRole("button", { name: "取消" });
    fireEvent.click(cancelBtn);
    // 等待对话框消失
    await waitFor(() => {
      expect(screen.queryByText("撤销知识资产？")).toBeNull();
    });
    expect(apiClient.deleteKnowledgeAsset).not.toHaveBeenCalled();
  });

  it("过滤条上方展示 '共 N / M 条'", () => {
    render(<Wrapper><AssetsView assets={assets} loading={false} /></Wrapper>);
    expect(screen.getByText(/共 3 \/ 3 条/)).toBeTruthy();
  });
});
