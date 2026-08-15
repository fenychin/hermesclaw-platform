/**
 * UploadsConnectorsView 测试（KB-2 补全）
 *
 * 覆盖：文本资产上传表单渲染、连接器注册表单渲染、
 * 上传/注册/同步按钮交互（mock apiClient）。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UploadsConnectorsView } from "../uploads-connectors-view";

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    createKnowledgeAsset: vi.fn(() => Promise.resolve({ assetId: "a-1", assetVersionId: "av-1", status: "parsed" })),
    createKnowledgeConnector: vi.fn(() => Promise.resolve({ binding: { connectorId: "conn-1" } })),
    syncKnowledgeConnector: vi.fn(() =>
      Promise.resolve({ assetVersionIds: ["av-1"], eventIds: [], receiptIds: [], failureReason: null }),
    ),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { apiClient } from "@/lib/api-client";

function Wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UploadsConnectorsView", () => {
  it("渲染文本资产上传表单", () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    expect(screen.getByText("文本资产上传")).toBeTruthy();
    expect(screen.getByPlaceholderText("知识内容（文本）")).toBeTruthy();
    expect(screen.getByText("登记资产")).toBeTruthy();
  });

  it("渲染连接器注册与同步表单", () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    expect(screen.getByText("连接器注册与同步")).toBeTruthy();
    expect(screen.getByText("注册连接器")).toBeTruthy();
    expect(screen.getByText("手动同步")).toBeTruthy();
  });

  it("填写内容后点击登记资产调用 createKnowledgeAsset", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    fireEvent.change(screen.getByPlaceholderText("知识内容（文本）"), {
      target: { value: "测试内容" },
    });
    fireEvent.change(screen.getByPlaceholderText("标题"), {
      target: { value: "测试标题" },
    });
    fireEvent.click(screen.getByText("登记资产"));

    await waitFor(() => {
      expect(apiClient.createKnowledgeAsset).toHaveBeenCalledWith(
        expect.objectContaining({ title: "测试标题", content: "测试内容" }),
      );
    });
  });

  it("注册连接器后输入文档点击手动同步调用 syncKnowledgeConnector", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // 注册连接器（获得 lastConnectorId）。
    fireEvent.change(screen.getByPlaceholderText("连接器 ID（如 conn-sharepoint）"), {
      target: { value: "conn-x" },
    });
    fireEvent.click(screen.getByText("注册连接器"));
    // 等 onSuccess 设置 lastConnectorId。
    await waitFor(() => {
      expect(apiClient.createKnowledgeConnector).toHaveBeenCalled();
    });
    // 输入同步文档。
    fireEvent.change(screen.getByPlaceholderText(/文档内容一行一条/), {
      target: { value: "外部内容" },
    });
    fireEvent.click(screen.getByText("手动同步"));

    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith(
        "conn-x",
        expect.objectContaining({ documents: [{ title: "外部文档 1", content: "外部内容" }] }),
      );
    });
  });
});
